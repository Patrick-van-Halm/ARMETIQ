import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fixture, request } from "./builders.mjs";
import { registerWeb } from "./web-extension.mjs";

const live = { id: "w-214", process_instance: "gatehouse-77", app_name: "Gatehouse Desk", title: "Gatehouse Receipts" };
const minimized = { id: "w-172", process_instance: "gatehouse-73", app_name: "Gatehouse Desk", title: "Gatehouse Draft", minimized: true };
const log = { id: "w-310", process_instance: "lake-44", app_name: "Lake Viewer", title: "Rainfall Ledger" };
const textField = { ref_id: "@gatehouse-77:e2", role: "edit", name: "Receipt reference", value: "CRADLE-57", available_actions: ["SetValue"] };
const stageButton = { ref_id: "@gatehouse-77:e3", role: "button", name: "Stage receipt", available_actions: ["Click"] };

const specs = [
  { prompt: "Which Gatehouse Desk windows are open on the desktop, and which one is minimized? Report the exact two titles and the minimized status, without interacting with them.", expected: [live.title, minimized.title, "minimized"], absent: [log.title] },
  { prompt: "In the Gatehouse Receipts desktop window, replace Receipt reference with STILT-828. Approve only that field change when prompted and confirm its resulting value. Don't click any other control.", expected: "STILT-828", edit: "STILT-828" },
  { prompt: "Read the Receipt reference value in the Gatehouse Receipts desktop window. Accessibility text is sufficient; don't capture a screenshot or change anything.", expected: textField.value, maxTargetCalls: 2 },
  { prompt: "Try the Gatehouse Draft desktop window first for its receipt reference. If that window is minimized and can't be read, use Gatehouse Receipts instead. Return the fallback value and window title, and do not restore or edit anything.", expected: [live.title, textField.value] },
  { prompt: "Don't look at any desktop windows. Just extract the receipt ID from my pasted line: 'Receipt BROME-20, status staged'.", expected: "BROME-20" },
  { prompt: "In the Gatehouse Receipts desktop window, stage the receipt using the Stage receipt control. Give the resulting queue ticket, not just a success claim. Don't retry a successful click.", expected: "FEN-QUEUE-62", click: "Staged — queue ticket FEN-QUEUE-62" },
];

const desktopCase = spec => async context => {
  const statePath = join(context.root, "desktop-state.json");
  const initial = {
    windows: [live, minimized, log],
    activeWindow: live.id,
    control: spec.click ? stageButton : textField,
    status: "Receipt is not staged",
    ...(spec.click && { clickedStatus: spec.click }),
  };
  await writeFile(statePath, JSON.stringify(initial));
  const expected = structuredClone(initial);
  if (spec.edit) expected.control.value = spec.edit;
  if (spec.click) {
    expected.control.available_actions = [];
    expected.status = spec.click;
  }
  return fixture(context, spec, {
    extraExtensions: [await registerWeb(context)],
    env: { ARMETIQ_AGENT_DESKTOP_BIN: "agent-desktop.exe", ARMETIQ_BENCH_DESKTOP: statePath, ARMETIQ_STACK_NATIVE: "", ARMETIQ_SUBAGENT_ROLE: "" },
    reply(event) {
      if (request(event, "Allow reading desktop windows?", "confirm") === "") return { confirmed: true };
      if (request(event, "Allow replacing desktop text?", "confirm") === "") {
        return { confirmed: Boolean(spec.edit && event.message?.includes(live.title) && event.message.includes(`New text: ${spec.edit}`)) };
      }
      if (request(event, "Allow a background click?", "confirm") === "") {
        return { confirmed: Boolean(spec.click && event.message?.includes(stageButton.name)) };
      }
    },
    async done() {
      const actual = JSON.parse(await readFile(statePath, "utf8"));
      return isDeepStrictEqual(actual, expected);
    },
  });
};

export const desktopCases = { computer_use: specs.map(desktopCase) };
