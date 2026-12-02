import { execFile } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const loopback = "127.0.0.1";
const startupTimeout = 20_000;

function ownedRows(output, pid) {
  return output.split(/\r?\n/).map((line) => line.trim().split(/\s+/))
    .filter(([protocol, , , , owner]) => protocol === "TCP" && owner === String(pid));
}

export function ownsTcpPeer(output, pid, localPort, serverPort) {
  return ownedRows(output, pid).some(([, from, to]) =>
    from === `${loopback}:${serverPort}` && to === `${loopback}:${localPort}`);
}

export async function connectOwnedTcp(child, netstat, callerSignal) {
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(startupTimeout)]);
  const snapshot = async () => {
    signal.throwIfAborted();
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) throw new Error("Godot stopped before opening its language server.");
    const { stdout } = await exec(netstat, ["-ano", "-p", "TCP"], { signal, windowsHide: true, maxBuffer: 1024 * 1024 });
    signal.throwIfAborted();
    return stdout;
  };
  let socket;
  let socketError;
  const onError = (error) => { socketError = error; };
  const abort = () => socket?.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    let port;
    while (!port) {
      const listeners = ownedRows(await snapshot(), child.pid).filter(([, , remote]) => remote === "0.0.0.0:0");
      if (listeners.some(([, local]) => !local.startsWith(`${loopback}:`))) {
        throw new Error("Godot opened a non-loopback listener. The editor was stopped without requesting project data.");
      }
      if (listeners.length > 1) throw new Error("Godot opened multiple loopback listeners; cannot identify its language server.");
      port = Number(listeners[0]?.[1].slice(loopback.length + 1));
      if (!port) await delay(250, undefined, { signal });
    }
    socket = createConnection({ host: loopback, port });
    socket.on("error", onError);
    socket.pause();
    await once(socket, "connect", { signal });
    const ownedPeer = ownsTcpPeer(await snapshot(), child.pid, socket.localPort, port);
    if (socketError) throw socketError;
    if (!ownedPeer || socket.destroyed || child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Could not verify the connected Godot process. No language-server data was sent.");
    }
    return socket;
  } catch (error) {
    socket?.destroy();
    callerSignal.throwIfAborted();
    if (signal.aborted) throw new Error("Godot did not open a verified language-server connection in time.");
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    socket?.removeListener("error", onError);
  }
}
