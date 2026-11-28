use std::collections::HashMap;

pub fn callback_parameters(
    url: &tauri::Url,
    redirect: &str,
    expected_state: &str,
) -> Option<HashMap<String, String>> {
    let expected = tauri::Url::parse(redirect).ok()?;
    if url.scheme() != expected.scheme()
        || url.host_str() != expected.host_str()
        || url.port() != expected.port()
        || url.path() != expected.path()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let mut pairs = HashMap::new();
    for (key, value) in url.query_pairs() {
        if pairs.insert(key.into_owned(), value.into_owned()).is_some() {
            return None;
        }
    }
    if pairs.get("state").map(String::as_str) != Some(expected_state) {
        return None;
    }
    Some(pairs)
}

#[cfg(test)]
mod tests {
    use super::*;
    const REDIRECT: &str = "http://127.0.0.1:54321/auth/callback";

    #[test]
    fn accepts_only_the_pending_browser_return() {
        let url = tauri::Url::parse(&format!(
            "{REDIRECT}?code=fixture&state=expected&client_id=oaiapp_fixture"
        ))
        .unwrap();
        let parameters = callback_parameters(&url, REDIRECT, "expected").unwrap();
        assert_eq!(parameters["code"], "fixture");
        assert!(callback_parameters(&url, REDIRECT, "another-attempt").is_none());
    }

    #[test]
    fn rejects_changed_origin_path_and_duplicate_state() {
        for link in [
            "https://127.0.0.1:54321/auth/callback?state=expected",
            "http://localhost:54321/auth/callback?state=expected",
            "http://127.0.0.1:54322/auth/callback?state=expected",
            "http://127.0.0.1:54321/callback?state=expected",
            "http://127.0.0.1:54321/auth/callback?state=expected&state=expected",
            "http://127.0.0.1:54321/auth/callback?state=expected#code=fixture",
            "http://user@127.0.0.1:54321/auth/callback?state=expected",
        ] {
            assert!(
                callback_parameters(&tauri::Url::parse(link).unwrap(), REDIRECT, "expected")
                    .is_none(),
                "{link}"
            );
        }
    }
}
