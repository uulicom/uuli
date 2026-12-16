// Per-profile choices for spoken launches. Smaller scores are closer.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(super) type Choices = BTreeMap<String, Choice>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Choice {
    pub heard: String,
    pub bundle: String,
    pub name: String,
    // Only stronger alternatives present when the person chose. An even
    // closer match after an app rename should prompt again.
    reviewed: BTreeMap<String, u8>,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
pub(super) struct App {
    pub bundle: String,
    pub name: String,
    pub path: String,
    pub score: u8,
}

pub(super) fn key(heard: &str) -> String {
    heard.split_whitespace().collect::<String>().to_lowercase()
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Decision {
    Open(usize),
    Ask {
        saved: Option<usize>,
        candidates: Vec<usize>,
    },
}

pub(super) fn remember(heard: String, chosen: &App, apps: &[App]) -> Choice {
    Choice {
        heard,
        bundle: chosen.bundle.clone(),
        name: chosen.name.clone(),
        reviewed: apps
            .iter()
            .filter(|a| a.score < chosen.score)
            .map(|a| (a.bundle.clone(), a.score))
            .collect(),
    }
}

pub(super) fn decide(apps: &[App], saved: Option<&Choice>, suggest_only: bool) -> Decision {
    let previous = saved.and_then(|choice| apps.iter().position(|a| a.bundle == choice.bundle));
    let mut candidates: Vec<_> = apps
        .iter()
        .enumerate()
        .filter(|(_, a)| a.score != u8::MAX)
        .filter(|(_, a)| match (saved, previous) {
            (Some(choice), Some(i)) => {
                a.score < apps[i].score
                    && a.score < choice.reviewed.get(&a.bundle).copied().unwrap_or(u8::MAX)
            }
            _ => true,
        })
        .map(|(i, _)| i)
        .collect();
    candidates.sort_by_key(|&i| apps[i].score);
    if let Some(i) = previous {
        if candidates.is_empty() {
            return Decision::Open(i);
        }
    } else if saved.is_none() && !suggest_only {
        let mut exact = candidates.iter().copied().filter(|&i| apps[i].score == 0);
        if let (Some(i), None) = (exact.next(), exact.next()) {
            return Decision::Open(i);
        }
    }
    Decision::Ask {
        saved: previous,
        candidates,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Decision::*;
    fn app(name: &str, score: u8) -> App {
        App {
            bundle: format!("test.{name}"),
            name: name.into(),
            path: format!("/{name}.app"),
            score,
        }
    }
    #[test]
    fn stronger_match_is_reviewed_once_even_when_it_is_exact() {
        let mut apps = vec![app("First", 5)];
        let old = remember("Example".into(), &apps[0], &apps);
        apps.extend([app("Equal", 5), app("Weaker", 6)]);
        assert_eq!(decide(&apps, Some(&old), false), Open(0));
        apps.push(app("Closer", 3));
        assert_eq!(
            decide(&apps, Some(&old), false),
            Ask {
                saved: Some(0),
                candidates: vec![3]
            }
        );
        let kept = remember("Example".into(), &apps[0], &apps);
        let serialized = serde_json::to_string(&kept).unwrap();
        let restored = serde_json::from_str(&serialized).unwrap();
        assert_eq!(decide(&apps, Some(&restored), false), Open(0));
        apps[3].score = 0;
        assert_eq!(
            decide(&apps, Some(&kept), false),
            Ask {
                saved: Some(0),
                candidates: vec![3]
            }
        );
        let updated = remember("Example".into(), &apps[3], &apps);
        assert_eq!(decide(&apps, Some(&updated), false), Open(3));
        let kept = remember("Example".into(), &apps[0], &apps);
        assert_eq!(decide(&apps, Some(&kept), false), Open(0));
        apps.push(app("Another", 2));
        assert_eq!(
            decide(&apps, Some(&kept), false),
            Ask {
                saved: Some(0),
                candidates: vec![4]
            }
        );
    }
    #[test]
    fn never_replace_a_missing_choice_or_auto_open_an_unconfirmed_guess() {
        let guess = app("Guess", 4);
        let saved = remember("Example".into(), &guess, std::slice::from_ref(&guess));
        let other = app("Other", 0);
        let ask = Ask {
            saved: None,
            candidates: vec![0],
        };
        assert_eq!(decide(&[guess], None, false), ask);
        assert_eq!(
            decide(std::slice::from_ref(&other), Some(&saved), false),
            ask
        );
        assert_eq!(decide(std::slice::from_ref(&other), None, true), ask);
        assert_eq!(decide(std::slice::from_ref(&other), None, false), Open(0));
        assert_eq!(
            decide(&[other, app("Duplicate", 0)], None, false),
            Ask {
                saved: None,
                candidates: vec![0, 1]
            }
        );
        assert_eq!(key("EXample Studio"), key("examplestudio"));
        assert_ne!(key("Example and Studio"), key("Example Studio"));
    }
}
