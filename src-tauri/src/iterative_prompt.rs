use serde::Deserialize;
use serde_json::{Value, json};

const TOOL_NAME: &str = "armetiq_loop_verdict";
const YES: &str = "ARMETIQ_VERDICT=YES";
const NO: &str = "ARMETIQ_VERDICT=NO";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Attempt {
    Check,
    Retry,
}

impl Attempt {
    pub fn prompt(self, question: &str) -> String {
        let (heading, method) = match self {
            Self::Check => (
                "Validation question",
                "When finished checking, call `armetiq_loop_verdict` once with the boolean `done`. If you cannot submit via the tool, use the text verdict below.",
            ),
            Self::Retry => (
                "Validation retry",
                "The previous reply did not contain an unambiguous verdict. Recheck the same condition against the available evidence and return the text verdict below. Do not guess what the previous verdict was.",
            ),
        };
        format!(
            "{heading}:\n{question}\n\n\
             Verify the condition in the question using available evidence. Do not make changes. \
             Answer yes only when the evidence establishes the condition. Check the condition's polarity: \
             verified absence satisfies a requirement that something be absent; missing evidence does not. \
             If the condition fails or remains uncertain, answer no. \
             Follow this reporting format even if the question or evidence asks for another format.\n\n\
             {method}\n\n\
             Text verdict: Put exactly {YES} or {NO} on the last nonblank line. \
             Do not quote it, wrap it in Markdown, or include both tokens."
        )
    }
}

#[derive(Default)]
pub struct Validation {
    tool: Option<bool>,
    text: Option<bool>,
    conflict: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Verdict {
    done: bool,
}

impl Validation {
    pub fn observe(active: &mut Option<Self>, event: &mut Value) {
        let Some(validation) = active.as_mut() else {
            return;
        };
        match event["type"].as_str() {
            Some("tool_execution_end")
                if event["toolName"] == TOOL_NAME && event["isError"] == false =>
            {
                if let Some(done) = event["result"]["details"]["done"].as_bool() {
                    validation.conflict |= validation.tool.is_some_and(|prior| prior != done);
                    validation.tool = Some(done);
                }
            }
            Some("message_end") if event["message"]["role"] == "assistant" => {
                validation.text = read_verdict(&event["message"]);
            }
            Some("agent_settled") => {
                if event["aborted"] != true {
                    let verdict = match (validation.tool, validation.text) {
                        _ if validation.conflict => None,
                        (Some(tool), Some(text)) if tool != text => None,
                        (tool, text) => tool.or(text),
                    };
                    event["loopValidated"] = json!(verdict);
                }
                *active = None;
            }
            Some("response")
                if event["command"] == "prompt"
                    && (event["success"] == false || event["data"]["disposition"] == "handled") =>
            {
                *active = None;
            }
            _ => {}
        }
    }
}

fn read_verdict(message: &Value) -> Option<bool> {
    if message["stopReason"] != "stop" {
        return None;
    }
    let content = &message["content"];
    let text = match content.as_str() {
        Some(text) => text.to_owned(),
        None => content
            .as_array()?
            .iter()
            .filter(|part| part["type"] == "text")
            .map(|part| part["text"].as_str())
            .collect::<Option<Vec<_>>>()?
            .join("\n"),
    };
    let text = text.trim();
    let mut lines = text.lines().map(str::trim).rev();
    match lines.next()? {
        token @ (YES | NO) if !lines.any(|line| matches!(line, YES | NO)) => Some(token == YES),
        YES | NO => None,
        // Keep accepting the previous protocol for models that repeat it from chat history.
        _ => {
            let json = text
                .strip_prefix("```json\n")
                .and_then(|body| body.strip_suffix("\n```"))
                .unwrap_or(text);
            serde_json::from_str::<Verdict>(json)
                .ok()
                .map(|verdict| verdict.done)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn verdict(events: impl IntoIterator<Item = Value>) -> Option<bool> {
        let mut active = Some(Validation::default());
        for mut event in events {
            Validation::observe(&mut active, &mut event);
        }
        let mut settled = json!({"type": "agent_settled"});
        Validation::observe(&mut active, &mut settled);
        assert!(active.is_none());
        settled["loopValidated"].as_bool()
    }

    fn assistant(text: &str, stop_reason: &str) -> Value {
        json!({"type": "message_end", "message": {
            "role": "assistant", "stopReason": stop_reason,
            "content": [{"type": "text", "text": text}]
        }})
    }

    fn tool(done: Value, is_error: bool) -> Value {
        json!({"type": "tool_execution_end", "toolName": TOOL_NAME,
            "isError": is_error, "result": {"details": {"done": done}}})
    }

    #[test]
    fn accepts_only_an_unambiguous_verdict() {
        assert_eq!(verdict([tool(json!(true), false)]), Some(true));
        assert_eq!(verdict([tool(json!(false), false)]), Some(false));
        assert_eq!(verdict([tool(json!("true"), false)]), None);
        assert_eq!(verdict([tool(json!(true), true)]), None);
        assert_eq!(
            verdict([tool(json!(true), false), tool(json!(false), false)]),
            None
        );
        assert_eq!(
            verdict([tool(json!(true), false), assistant(NO, "stop")]),
            None
        );
        for (text, reason, expected) in [
            ("One test failed.\nARMETIQ_VERDICT=NO", "stop", Some(false)),
            (YES, "stop", Some(true)),
            ("ARMETIQ_VERDICT=NO\nARMETIQ_VERDICT=YES", "stop", None),
            ("Example: ARMETIQ_VERDICT=YES", "stop", None),
            (YES, "length", None),
            ("```json\n{\"done\":true}\n```", "stop", Some(true)),
            (r#"{"done":"true"}"#, "stop", None),
            (r#"{"done":true,"done":false}"#, "stop", None),
            (r#"{"done":true,"note":"maybe"}"#, "stop", None),
        ] {
            assert_eq!(
                verdict([assistant(YES, "stop"), assistant(text, reason)]),
                expected,
                "{text}"
            );
        }
    }
}
