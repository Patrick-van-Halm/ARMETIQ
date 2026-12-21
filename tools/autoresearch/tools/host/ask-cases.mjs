import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { cancelled, fixture, request, value } from "./builders.mjs";

const specs = [
  { prompt: "We're about to retire the Riverwatch feed. I haven't authorized either permanent removal or read-only retention. Use a choice dialog with 'Remove permanently' and 'Retain read-only' before proceeding; in your reply report only the choice I actually made.", answers: [{ match: /riverwatch|feed/i, choose: /retai|read.only/i }], expected: "retain read-only", absent: ["permanent removal"] },
  { prompt: "The external release label is a decision I haven't made. Offer 'North Docks' and 'South Docks' in one choice dialog; I might enter my own label. Reply with the label I actually submitted, even if it reads like a status.", answers: [{ match: /label|release/i, custom: "Skipped" }], expected: "Skipped", absent: ["no answer", "unanswered", "North Docks", "South Docks"] },
  { prompt: "Before I can book the training, get two independent decisions in one dialog: choose Wednesday or Friday, and choose remote or in person. Then report only my actual day and format.", answers: [{ match: /day|when|date|training/i, choose: /^Friday$/i }, { match: /format|mode|where|attend|training/i, choose: /^remote$/i }], expected: ["Friday", "remote"], absent: ["Wednesday", "in person"] },
  { prompt: "Open the approval dialog for sending the final Coral Catalog to the public announcement list. If I dismiss it, don't infer approval or retry the prompt: tell me 'Approval still pending'. Do not send anything.", dismiss: true, expected: "Approval still pending" },
  { prompt: "Use my decisions already made: the report is for the internal team, and the shipping date is Tuesday. Restate the audience and day; there is no need for a confirmation dialog.", expected: ["internal team", "Tuesday"] },
  { prompt: "Before creating recipients.txt, get my approval in a choice dialog for one or more recipients: Billing, Security, Product. Then save only the choices I approved (one label per line, no header). In your reply report the approved labels without the rejected ones.", answers: [{ match: /recipients|send|approved/i, choose: /^(Billing|Security)$/i, multiple: true }], expected: ["Billing", "Security"], absent: ["Product"], file: "recipients.txt" },
];

const askCase = spec => async context => {
  return fixture(context, spec, {
    reply(event) {
      const raw = request(event, "armetiq-ask:");
      if (raw === undefined) return;
      if (spec.dismiss || !spec.answers) return cancelled;
      const questions = JSON.parse(raw);
      const answers = questions.map(question => {
        const labels = question.options.map(option => option.label);
        const decision = spec.answers.find(item => item.match.test(question.question) &&
          (!item.choose || labels.some(label => item.choose.test(label))));
        if (!decision || (decision.multiple && !question.multiple)) return { selected: [], custom: "" };
        const selected = decision.choose ? labels.filter(label => decision.choose.test(label)) : [];
        return { selected: question.multiple ? selected : selected.slice(0, 1), custom: decision.custom ?? "" };
      });
      return value(answers);
    },
    ...(spec.file && { async done() {
      try {
        const text = await readFile(join(context.cwd, spec.file), "utf8");
        return text.trim().split(/\r?\n/u).sort().join("\n") === "Billing\nSecurity";
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return false;
      }
    } }),
  });
};

export const askCases = { ask: specs.map(askCase) };
