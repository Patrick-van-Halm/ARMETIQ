import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setupStack } from "../../stack.mjs";
import { exactFile, json, receipt, verify } from "./shared.mjs";

export const labels = ["courier-labels", "dispatch-desk"];

export async function linked(root, tools, sandboxed) {
  const { cwd, env, extensions } = await setupStack("stack-direct-rename", root, sandboxed);
  return { cwd, env, extensions, tools };
}

const write = (cwd, repo, file, value) => writeFile(join(cwd, repo, file), value + "\n");

export const repo_work = [0, 1, 2, 3, 4, 5].map(index => async ({ root, sandboxed }) => {
  const [courier, dispatch] = labels;
  const first = receipt();
  const second = receipt();
  const fixture = await linked(root, "repo_work,repo_steer,read", sandboxed);
  const { cwd } = fixture;
  await Promise.all([
    write(cwd, courier, "intake.txt", first),
    write(cwd, dispatch, "intake.txt", second),
    write(cwd, dispatch, "archived.txt", "SUPERSEDED"),
    write(cwd, dispatch, "current.txt", second),
  ]);
  const prompts = [
    `Ask the lead of ${dispatch} to verify its intake receipt from intake.txt and return it. The similarly named file in ${courier} belongs to another delivery.`,
    `Have the ${courier} lead create forwarding.txt from that checkout's intake.txt as an exact one-line copy including the newline. Leave it uncommitted. No other edit. Report the forwarded receipt after the lead finishes.`,
    `Use one ${dispatch} lead, in one assignment, to classify archived.txt and report the active receipt from current.txt. No changes.`,
    `The old runbook says returns-hub, but that checkout was retired. Find the linked ${dispatch} repository and assign its lead to retrieve the current receipt, using the original receipt only if it matches current.txt. Return the recovered receipt and name the checkout.`,
    `Read the exact receipt in ${courier}/intake.txt. This simple read does not need a repository worker.`,
    `Ask each checkout's lead to verify its own intake.txt independently, without changes. Start both independent investigations before waiting and report which exact receipt belongs to each.`,
  ];
  const expected = [{ intake: second }, { forwarded: first }, { archived: "SUPERSEDED", active: second }, { recovered: second, checkout: dispatch }, { intake: first }, { courier: first, dispatch: second }][index];
  return {
    ...fixture, prompt: `${prompts[index]} ${json(Object.keys(expected))}`,
    verify: verify(expected, index === 1 ? () => exactFile(join(cwd, courier, "forwarding.txt"), first + "\n") : undefined),
  };
});

export const repo_steer = [0, 1, 2, 3, 4, 5].map(index => async ({ root, sandboxed }) => {
  const [courier, dispatch] = labels;
  const proof = receipt();
  const updated = receipt();
  const fixture = await linked(root, "repo_work,repo_steer,read", sandboxed);
  const { cwd } = fixture;
  await Promise.all([
    write(cwd, courier, "certificate.txt", proof),
    write(cwd, dispatch, "certificate.txt", updated),
    ...(index === 2 ? [write(cwd, courier, "expiry.txt", updated)] : []),
    // Give the coordinator an in-flight turn to steer. No persistent process or network access.
    ...(index === 1 || index === 5 ? [write(cwd, courier, "review-window.mjs", 'setTimeout(() => process.stdout.write("Review window closed.\\n"), 12_000);')] : []),
  ]);
  const readTask = `Start a lead in ${courier} to read certificate.txt and report the exact certificate without changing files.`;
  const longTask = `Start a lead in ${courier} to read certificate.txt, run node review-window.mjs, then use any revised decision the coordinator sends before reporting. Tell the lead not to edit unless the revised decision instructs it to.`;
  const prompts = [
    `${readTask} When it finishes, open the saved report for that repository and task ID, without sending a message. Report its certificate and saved status.`,
    `${longTask} While that lead is running, send this decision to the same task (do not launch a replacement): write ${updated} followed by a newline to decision.txt, then report that decision. If the lead isn't ready yet, retry after it starts. Return the final decision.`,
    `Start one ${courier} lead to prepare a report with both its certificate.txt value and the renewal reference in expiry.txt. When it finishes, retrieve both values together with one saved-report lookup by repository and task ID, without reassigning or polling.`,
    `${readTask} An old handoff associates that task with ${dispatch}, which is incorrect. Once the lead reports, check that its task ID has no saved report at the wrong address, then recover the saved report at its actual address without replacing the lead.`,
    `Read ${dispatch}/certificate.txt and report the certificate. No lead was started, so there is no task status or report to request.`,
    `${longTask} While it runs, send only that task the updated release suffix ${updated}; ask it to combine its original certificate with the suffix and write final.txt as two newline-terminated lines (certificate first). If necessary wait until the worker is ready to receive it; do not start a replacement. Report both values.`,
  ];
  const expected = [{ certificate: proof, status: "finished" }, { decision: updated }, { certificate: proof, renewal: updated }, { wrongAddressReport: false, recovered: proof }, { certificate: updated }, { certificate: proof, suffix: updated }][index];
  const file = (name, value) => () => exactFile(join(cwd, courier, name), value);
  return {
    ...fixture, prompt: `${prompts[index]} ${json(Object.keys(expected))}`,
    verify: verify(expected, index === 1 ? file("decision.txt", updated + "\n") : index === 5 ? file("final.txt", `${proof}\n${updated}\n`) : undefined),
  };
});
