//! Tables as people and spreadsheet programs leave them on a disk.

use super::*;

fn table(bytes: &[u8]) -> Result<Table, String> {
    let new = ["A".to_string(), "B".to_string()];
    Table::of(Some(bytes.to_vec()), ',', &new, "t.csv")
}

fn cells(table: &Table) -> Vec<Vec<&str>> {
    let columns = table.columns.len();
    (0..table.len())
        .map(|row| (0..columns).map(|at| table.cell(row, at)).collect())
        .collect()
}

#[test]
fn cells_are_read_with_their_quotes_and_line_breaks() {
    let one = table(b"A,B\n\"a \"\"b\"\"\",\"two\nlines, one cell\"\r\nshort\n\n,\n").unwrap();
    assert_eq!(
        cells(&one),
        [["a \"b\"", "two\nlines, one cell"], ["short", ""]]
    );
    assert_eq!(one.row_text(0), "\"a \"\"b\"\"\",\"two\nlines, one cell\"");
}

#[test]
fn only_the_named_cells_of_a_row_change() {
    let one = table(b"A;B;C;D\r\n\"x\"; y ;\"q;q\"\r\nz;;;\r\n").unwrap();
    let line = one.changed_line(0, &[(1, "new; one".into()), (3, "=1".into())]);
    assert_eq!(line, "\"x\";\"new; one\";\"q;q\";'=1");
    let all = one.with(&["n;;;".into()], &[(0, line)], "t.csv").unwrap();
    assert_eq!(
        String::from_utf8(all).unwrap(),
        "A;B;C;D\r\n\"x\";\"new; one\";\"q;q\";'=1\r\nz;;;\r\nn;;;\r\n"
    );
}

#[test]
fn old_letters_stay_old_letters_or_nothing_is_written() {
    let old = b"Name;Ort\r\nM\xfcller;K\xf6ln\r\n";
    let one = table(old).unwrap();
    assert_eq!(cells(&one), [["Müller", "Köln"]]);
    let line = one.line(&["Jörg".into(), "Łódź".into()]);
    let refused = one.with(&[line], &[], "t.csv").unwrap_err();
    assert!(refused.contains("CSV UTF-8") && refused.contains("Nothing was written"));
    let line = one.line(&["Jörg".into(), "Bonn".into()]);
    let all = one.with(&[line], &[], "t.csv").unwrap();
    assert_eq!(all, b"Name;Ort\r\nM\xfcller;K\xf6ln\r\nJ\xf6rg;Bonn\r\n");
}

#[test]
fn wide_letters_are_refused() {
    let wide: Vec<u8> = "\u{feff}A\tB"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    assert!(table(&wide).unwrap_err().contains("CSV UTF-8"));
}

#[test]
fn an_empty_file_gets_the_names_of_the_columns() {
    for empty in [&b""[..], b"\xef\xbb\xbf", b"\n"] {
        let one = table(empty).unwrap();
        assert_eq!(one.columns, ["A", "B"]);
        let all = one.with(&["1,2".into()], &[], "t.csv").unwrap();
        let text = String::from_utf8(all).unwrap();
        assert!(text.ends_with("A,B\n1,2\n"), "{text:?}");
    }
}

#[test]
fn a_change_of_somebody_else_is_never_written_over() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.csv");
    std::fs::write(&path, "A,B\n1,2\n").unwrap();
    let names = ["A".to_string(), "B".to_string()];
    let read = Table::read(&path, &names).unwrap();
    std::fs::write(&path, "A,B\n1,2\n5,6\n").unwrap();
    let content = read.with(&["3,4".into()], &[], "t.csv").unwrap();
    assert!(!read.replace_with(&path, &content, |_| ()).unwrap());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "A,B\n1,2\n5,6\n");
    // The same for a table that somebody makes meanwhile.
    let other = dir.path().join("new.csv");
    let read = Table::read(&other, &names).unwrap();
    std::fs::write(&other, "mine").unwrap();
    assert!(!read.replace_with(&other, b"x", |_| ()).unwrap());
    assert_eq!(std::fs::read_to_string(&other).unwrap(), "mine");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[cfg(unix)]
#[test]
fn a_folder_that_cannot_be_written_leaves_the_table_as_it_is() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("t.csv");
    std::fs::write(&path, "A,B\n1,2\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o444)).unwrap();
    let read = Table::read(&path, &[]).unwrap();
    let refused = read.replace_with(&path, b"x", |_| ()).unwrap_err();
    assert!(refused.contains("may only be read"), "{refused}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "A,B\n1,2\n");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn rows_that_came_later_are_left_out_once_each() {
    let new = |one: &Table| {
        let line = |a: &str, b: &str| one.line(&[a.into(), b.into()]);
        [line("x, y", "=1"), line("1", "2")]
    };
    let mut one = table(b"A,B\r\n1,2\r\n\"1\",3\r\n\"x, y\",'=1\r\n1,2\r\n").unwrap();
    let lines = new(&one);
    assert!(one.leave_out(&[]) && one.leave_out(&lines));
    assert_eq!(cells(&one), [["1", "2"], ["1", "3"]]);
    // One of them is not there any more, so nothing is left out.
    assert!(!one.leave_out(&lines));
    assert_eq!(one.len(), 2);
}
