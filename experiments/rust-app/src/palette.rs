#[derive(Debug)]
pub struct Palette {
    pub title: String,
    pub colors: [u32; 5],
}

pub fn parse(text: &str) -> Option<Vec<Palette>> {
    let items = text
        .lines()
        .map(|line| {
            let mut fields = line.split('|');
            let title = fields.next()?.trim();
            if title.is_empty() || title.contains('\0') {
                return None;
            }
            let mut colors = [0; 5];
            for color in &mut colors {
                let hex = fields.next()?;
                if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                *color = u32::from_str_radix(hex, 16).ok()?;
            }
            fields.next().is_none().then_some(Palette {
                title: title.to_owned(),
                colors,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    (!items.is_empty()).then_some(items)
}

pub fn advanced(index: usize, step: i32, length: usize) -> usize {
    match step {
        1 => (index + 1) % length,
        -1 => (index + length - 1) % length,
        _ => index,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn palettes_and_navigation() {
        let book = parse(include_str!("../resources/palettes.txt")).unwrap();
        assert_eq!(book.len(), 3);
        assert_eq!(book[0].title, "Santa Fe at dawn");
        assert_eq!(book[1].colors[1], 0x248066);
        assert_eq!(advanced(0, -1, book.len()), 2);
        assert_eq!(advanced(2, 1, book.len()), 0);
        for bad in [
            "",
            "bad",
            "|123456",
            "Name|ABCDEF|123456|123456|123456|+00000",
        ] {
            assert!(parse(bad).is_none());
        }
    }
}
