use super::Case;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub(super) struct Route {
    agent: String,
    validators: Vec<String>,
}

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Flow {
    Routes { routes: Vec<Route> },
    Legacy { stages: Vec<Vec<String>> },
}

impl Flow {
    pub(super) fn validate(&mut self, cases: &mut [Case]) -> Result<(), String> {
        match self {
            Self::Legacy { stages } => validate_stages(stages, cases),
            Self::Routes { routes } => validate_routes(routes, cases),
        }
    }

    // Only explicit validators belong on automatic routes. Other agents still need an assignment.
    pub(super) fn migrate(&mut self, cases: &mut [Case]) -> Result<(), String> {
        let Self::Legacy { stages } = self else {
            return Ok(());
        };
        validate_stages(stages, cases)?;
        let by_name: HashMap<_, _> = cases.iter().map(|case| (&case.name, case)).collect();
        let mut routes: Vec<Route> = Vec::new();
        for name in stages.iter().flatten() {
            if let Some(sources) = &by_name[name].validates {
                for route in &mut routes {
                    if sources.contains(&route.agent)
                        || route.validators.iter().any(|v| sources.contains(v))
                    {
                        route.validators.push(name.clone());
                    }
                }
            } else {
                routes.push(Route {
                    agent: name.clone(),
                    validators: Vec::new(),
                });
            }
        }
        for case in cases {
            case.validates = None;
        }
        *self = Self::Routes { routes };
        Ok(())
    }
}

fn validate_routes(routes: &mut [Route], cases: &[Case]) -> Result<(), String> {
    let names: HashSet<_> = cases.iter().map(|case| case.name.as_str()).collect();
    let mut agents = HashSet::new();
    let mut validators = HashSet::new();
    for route in routes {
        route.agent = route.agent.trim().to_owned();
        if !names.contains(route.agent.as_str()) || !agents.insert(route.agent.as_str()) {
            return Err(format!(
                "Missing or duplicate workflow agent '{}'.",
                route.agent
            ));
        }
        let mut seen = HashSet::new();
        for name in &mut route.validators {
            *name = name.trim().to_owned();
            if !names.contains(name.as_str()) || !seen.insert(name.as_str()) {
                return Err(format!(
                    "Missing or duplicate validator '{name}' for '{}'.",
                    route.agent
                ));
            }
            validators.insert(name.as_str());
        }
    }
    if agents.is_empty()
        || !agents.is_disjoint(&validators)
        || agents.len() + validators.len() != cases.len()
    {
        return Err(
            "Assign each case as either an agent or a validator on at least one route.".into(),
        );
    }
    for case in cases {
        if case.validates.is_some() {
            return Err(
                "Choose validators on the agent's route instead of using stage targets.".into(),
            );
        }
        if let Some(sources) = &case.depends_on {
            let mut seen = HashSet::new();
            for source in sources {
                if source == &case.name || !names.contains(source.as_str()) || !seen.insert(source)
                {
                    return Err(format!(
                        "Invalid report dependency '{source}' for '{}'.",
                        case.name
                    ));
                }
            }
        }
    }
    Ok(())
}

fn validate_stages(stages: &mut [Vec<String>], cases: &mut [Case]) -> Result<(), String> {
    if stages.is_empty() || stages.iter().any(Vec::is_empty) {
        return Err("Add at least one case to each flow stage.".into());
    }
    let mut remaining: HashSet<_> = cases.iter().map(|case| case.name.as_str()).collect();
    for name in stages.iter_mut().flatten() {
        *name = name.trim().to_owned();
        if !remaining.remove(name.as_str()) {
            return Err(format!(
                "Flow case '{name}' is missing or used more than once."
            ));
        }
    }
    if !remaining.is_empty() {
        return Err("Assign each case to exactly one flow stage.".into());
    }
    let stages: HashMap<_, _> = stages
        .iter()
        .enumerate()
        .flat_map(|(stage, names)| names.iter().map(move |name| (name.as_str(), stage)))
        .collect();
    for case in cases {
        let (targets, action) = match (&mut case.validates, &mut case.depends_on) {
            (Some(_), Some(_)) => {
                return Err(format!(
                    "'{}' cannot both validate cases and use report dependencies.",
                    case.name
                ));
            }
            (Some(targets), None) if targets.is_empty() => {
                return Err(format!(
                    "Choose at least one case for '{}' to validate.",
                    case.name
                ));
            }
            (Some(targets), None) => (targets, "validate"),
            (None, Some(targets)) => (targets, "receive reports from"),
            (None, None) => continue,
        };
        targets
            .iter_mut()
            .for_each(|target| *target = target.trim().to_owned());
        let mut seen = HashSet::new();
        for target in targets {
            if stages
                .get(target.as_str())
                .is_none_or(|stage| *stage >= stages[case.name.as_str()])
            {
                return Err(format!(
                    "'{}' can only {action} cases in an earlier stage: '{target}' is not one.",
                    case.name
                ));
            }
            if !seen.insert(target.as_str()) {
                return Err(format!(
                    "'{}' cannot {action} '{target}' more than once.",
                    case.name
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn migration_keeps_explicit_reviews_on_their_own_assignments() {
        let mut cases: Vec<Case> = ["Design", "Build", "Docs", "Review", "Verify"]
            .into_iter()
            .map(|name| serde_json::from_value(json!({"name":name,"description":name,"provider":"local","id":"test","effort":"off"})).unwrap())
            .collect();
        cases[3].validates = Some(vec!["Design".into(), "Build".into()]);
        cases[4].validates = Some(vec!["Review".into()]);
        let mut flow: Flow = serde_json::from_value(
            json!({"stages":[["Design","Build","Docs"],["Review"],["Verify"]]}),
        )
        .unwrap();
        flow.migrate(&mut cases).unwrap();
        flow.validate(&mut cases).unwrap();
        assert_eq!(
            serde_json::to_value(&flow).unwrap(),
            json!({"routes":[
                {"agent":"Design","validators":["Review","Verify"]},
                {"agent":"Build","validators":["Review","Verify"]},
                {"agent":"Docs","validators":[]}
            ]})
        );
        for (agent, validators) in [
            ("Design", json!(["Design"])),
            ("Build", json!([])),
            ("Design", json!(["Review", "Review"])),
            ("Design", json!(["Missing"])),
        ] {
            let mut invalid = flow.clone();
            let Flow::Routes { routes } = &mut invalid else {
                unreachable!()
            };
            routes[0].agent = agent.into();
            routes[0].validators = serde_json::from_value(validators).unwrap();
            assert!(invalid.validate(&mut cases).is_err());
        }
    }
}
