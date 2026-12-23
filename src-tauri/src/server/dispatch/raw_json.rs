use std::borrow::Cow;

pub(super) type Fields<'a> = Vec<(Cow<'a, str>, &'a str)>;

pub(super) struct Json<'a> {
    pub(super) raw: &'a str,
    pub(super) at: usize,
}

impl<'a> Json<'a> {
    pub(super) fn new(raw: &'a str) -> Self {
        Self { raw, at: 0 }
    }

    pub(super) fn peek(&mut self) -> Option<u8> {
        loop {
            match *self.raw.as_bytes().get(self.at)? {
                b' ' | b'\t' | b'\r' | b'\n' => self.at += 1,
                byte => return Some(byte),
            }
        }
    }

    fn skip_string(&mut self) -> Option<()> {
        self.at += 1;
        loop {
            let rest = self.raw.as_bytes().get(self.at..)?;
            let found = memchr::memchr2(b'"', b'\\', rest)?;
            let escape = rest[found] == b'\\';
            self.at += found + 1 + usize::from(escape);
            if !escape {
                return Some(());
            }
        }
    }

    pub(super) fn value(&mut self) -> Option<&'a str> {
        let first = self.peek()?;
        let start = self.at;
        let bytes = self.raw.as_bytes();
        match first {
            b'"' => self.skip_string()?,
            b'{' | b'[' => {
                let mut depth = 0;
                loop {
                    match *bytes.get(self.at)? {
                        b'"' => {
                            self.skip_string()?;
                            continue;
                        }
                        b'{' | b'[' => depth += 1,
                        b'}' | b']' => depth -= 1,
                        _ => {}
                    }
                    self.at += 1;
                    if depth == 0 {
                        break;
                    }
                }
            }
            _ => {
                let ends = |byte: &u8| matches!(byte, b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n');
                self.at += bytes[start..].iter().position(ends).unwrap_or(bytes.len() - start);
            }
        }
        self.raw.get(start..self.at)
    }

    pub(super) fn next(&mut self) -> Option<bool> {
        let byte = self.peek()?;
        self.at += 1;
        let empty = matches!(byte, b'{' | b'[') && matches!(self.peek()?, b'}' | b']');
        self.at += usize::from(empty);
        Some(!empty && !matches!(byte, b'}' | b']'))
    }

    pub(super) fn name(&mut self) -> Option<Cow<'a, str>> {
        let raw = self.value()?;
        self.peek()?;
        self.at += 1;
        if raw.contains('\\') {
            return serde_json::from_str(raw).ok().map(Cow::Owned);
        }
        raw.strip_prefix('"')?.strip_suffix('"').map(Cow::Borrowed)
    }

    pub(super) fn fields(&mut self) -> Option<Fields<'a>> {
        let mut fields = Vec::new();
        if self.peek()? != b'{' {
            self.value()?;
            return Some(fields);
        }
        while self.next()? {
            fields.push((self.name()?, self.value()?));
        }
        Some(fields)
    }
}

pub(super) fn last<'a>(fields: &[(Cow<'a, str>, &'a str)], name: &str) -> Option<&'a str> {
    fields.iter().rfind(|(field, _)| field == name).map(|(_, value)| *value)
}

pub(super) fn field<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    last(&Json::new(raw).fields()?, name)
}

pub(super) fn write_name(out: &mut String, name: &str) -> Option<()> {
    if !out.ends_with('{') {
        out.push(',');
    }
    if name.bytes().any(|byte| byte < b' ' || matches!(byte, b'"' | b'\\')) {
        out.push_str(&serde_json::to_string(name).ok()?);
    } else {
        out.push('"');
        out.push_str(name);
        out.push('"');
    }
    out.push(':');
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn scanned_fields_match_a_full_parse() {
        for raw in [
            r#"{"a":1,"b":{"c":[1,{"d":"}]"}],"e":"\\"},"a":"\"","t":true,"n":-1.5e3}"#,
            " { \"\\u0061\" : [ 1 , [ ] , { } ] ,\n\t\"b\\\"\" : \"ä,:{\" , \"\" : null } ",
            "{}",
            " { } ",
        ] {
            let fields = Json::new(raw).fields().unwrap();
            let parsed: serde_json::Map<String, Value> = serde_json::from_str(raw).unwrap();
            for (name, value) in &parsed {
                assert_eq!(serde_json::from_str::<Value>(last(&fields, name).unwrap()).unwrap(), *value, "{raw}");
            }
            assert!(fields.iter().all(|(name, _)| parsed.contains_key(name.as_ref())));
        }
        assert_eq!(field(r#"[{"a":1}]"#, "a"), None);
        assert_eq!(field(r#""a""#, "a"), None);
    }

    #[test]
    fn broken_input_ends_the_scan_without_a_panic() {
        for broken in ["", " ", "{", "[", "{\"a", "{\"a\"", "{\"a\":", "{\"a\":[1", "\"\\", "}", ",", "{1:2}"] {
            assert!(Json::new(broken).fields().is_none_or(|fields| fields.is_empty()), "{broken}");
        }
    }
}
