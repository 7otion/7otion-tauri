use std::borrow::Cow;
use std::ops::Range;

/// A place in a statement that takes a param.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Placeholder<'s> {
    /// `?`
    Plain,
    /// `?N`
    Numbered(usize),
    /// `:name`, `@name` or `$name`, its first character included.
    Named(&'s str),
}

impl Placeholder<'_> {
    /// Whether sqlx finds the param of it: of the names only `$N`, counted from one.
    pub(crate) fn is_bindable(self) -> bool {
        let Self::Named(name) = self else {
            return true;
        };
        name.strip_prefix('$').is_some_and(|number| {
            number
                .bytes()
                .take_while(u8::is_ascii_digit)
                .any(|digit| digit != b'0')
        })
    }
}

/// The placeholders of a text in order, with where each stands, past quotes, brackets and comments.
#[derive(Clone)]
pub(crate) struct Placeholders<'s> {
    sql: &'s str,
    at: usize,
}

impl<'s> Placeholders<'s> {
    pub(crate) fn of(sql: &'s str) -> Self {
        Self { sql, at: 0 }
    }

    /// Past `end`, or to the end of the text when it never comes.
    fn past(&self, from: usize, end: &str) -> usize {
        self.sql[from..]
            .find(end)
            .map_or(self.sql.len(), |found| from + found + end.len())
    }

    /// Past the bytes from `from` on that `belongs` takes.
    fn past_all(&self, from: usize, belongs: impl Fn(u8) -> bool) -> usize {
        let taken = self.sql.as_bytes()[from..]
            .iter()
            .take_while(|byte| belongs(**byte))
            .count();
        from + taken
    }
}

impl<'s> Iterator for Placeholders<'s> {
    type Item = (Range<usize>, Placeholder<'s>);

    fn next(&mut self) -> Option<Self::Item> {
        let bytes = self.sql.as_bytes();
        while let Some(byte) = bytes.get(self.at) {
            let from = self.at;
            let next = bytes.get(from + 1);
            self.at = match byte {
                b'\'' => self.past(from + 1, "'"),
                b'"' => self.past(from + 1, "\""),
                b'`' => self.past(from + 1, "`"),
                b'[' => self.past(from + 1, "]"),
                b'-' if next == Some(&b'-') => self.past(from + 2, "\n"),
                b'/' if next == Some(&b'*') => self.past(from + 2, "*/"),
                b'?' => {
                    self.at = self.past_all(from + 1, |byte| byte.is_ascii_digit());
                    let number = &self.sql[from + 1..self.at];
                    // SQLite refuses a number too long to parse.
                    let placeholder = number
                        .parse()
                        .map_or(Placeholder::Plain, Placeholder::Numbered);
                    return Some((from..self.at, placeholder));
                }
                b':' | b'@' | b'$' if next.is_some_and(|next| is_identifier(*next)) => {
                    self.at = self.past_all(from + 1, is_identifier);
                    let name = &self.sql[from..self.at];
                    return Some((from..self.at, Placeholder::Named(name)));
                }
                // To its end, since a `$` inside an identifier is part of its name.
                byte if is_identifier(*byte) => self.past_all(from, is_identifier),
                _ => from + 1,
            };
        }
        None
    }
}

/// `sql` with each plain `?` given the number SQLite counts it as, one past the largest before it,
/// where others stand beside it: sqlx counts the plain ones by themselves.
pub(crate) fn numbered(sql: &str) -> Cow<'_, str> {
    let is_plain = |(_, placeholder): (_, Placeholder<'_>)| placeholder == Placeholder::Plain;
    let mut all = Placeholders::of(sql);
    if !all.clone().any(is_plain) || all.all(is_plain) {
        return Cow::Borrowed(sql);
    }

    let mut text = String::with_capacity(sql.len() + 16);
    let mut copied = 0;
    let mut largest = 0;
    let mut names = Vec::new();
    for (place, placeholder) in Placeholders::of(sql) {
        match placeholder {
            Placeholder::Plain => {
                largest += 1;
                text.push_str(&sql[copied..place.end]);
                text.push_str(&largest.to_string());
                copied = place.end;
            }
            Placeholder::Numbered(number) => largest = largest.max(number),
            Placeholder::Named(name) if names.contains(&name) => {}
            Placeholder::Named(name) => {
                largest += 1;
                names.push(name);
            }
        }
    }
    text.push_str(&sql[copied..]);
    Cow::Owned(text)
}

fn is_identifier(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$' || byte >= 0x80
}
