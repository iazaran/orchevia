//! Made-up apps on this computer, with real HTTP. Each behaves as its
//! documentation says. Nothing here reaches a real one.

use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug)]
pub(crate) struct Asked {
    pub method: String,
    pub path: String,
    pub query: Vec<(String, String)>,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

impl Asked {
    pub fn q(&self, name: &str) -> &str {
        let found = self.query.iter().find(|(one, _)| one == name);
        found.map_or("", |(_, value)| value)
    }
    pub fn number(&self, name: &str, usual: usize) -> usize {
        self.q(name).parse().unwrap_or(usual)
    }
    pub fn h(&self, name: &str) -> &str {
        self.headers.get(name).map_or("", String::as_str)
    }
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or_default()
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Says {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub(crate) fn says(status: u16, body: Value) -> Says {
    Says {
        status,
        headers: vec![("Content-Type".into(), "application/json".into())],
        body: body.to_string().into_bytes(),
    }
}

impl Says {
    pub fn with(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }
}

pub(crate) fn file(bytes: &[u8]) -> Says {
    Says {
        status: 200,
        headers: vec![("Content-Type".into(), "application/pdf".into())],
        body: bytes.to_vec(),
    }
}

/// What goes wrong with the next request that fits.
#[derive(Clone)]
pub(crate) enum Trick {
    /// Answer this and do nothing.
    Answer(Says),
    /// Do it, and break the connection off before the answer.
    DoAndHangUp,
    /// Break the connection off without doing it.
    HangUp,
}

type App = Box<dyn FnMut(&Asked) -> Says + Send>;

#[derive(Clone)]
pub(crate) struct Stand {
    pub port: u16,
    asked: Arc<Mutex<Vec<Asked>>>,
    tricks: Arc<Mutex<VecDeque<(String, Trick)>>>,
}

impl Stand {
    pub fn start(app: impl FnMut(&Asked) -> Says + Send + 'static) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let stand = Self {
            port: listener.local_addr().unwrap().port(),
            asked: Arc::default(),
            tricks: Arc::default(),
        };
        let app: Arc<Mutex<App>> = Arc::new(Mutex::new(Box::new(app)));
        let inner = stand.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (app, inner) = (Arc::clone(&app), inner.clone());
                std::thread::spawn(move || inner.serve(stream, &app));
            }
        });
        stand
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// The next request with `part` in its method and path goes wrong.
    pub fn trick(&self, part: &str, trick: Trick) {
        self.tricks.lock().unwrap().push_back((part.into(), trick));
    }

    pub fn asked(&self) -> Vec<Asked> {
        self.asked.lock().unwrap().clone()
    }

    /// Everything goes well again.
    pub fn forget_tricks(&self) {
        self.tricks.lock().unwrap().clear();
    }

    fn serve(&self, mut stream: std::net::TcpStream, app: &Mutex<App>) -> Option<()> {
        let asked = read(&mut stream)?;
        self.asked.lock().unwrap().push(asked.clone());
        let line = format!("{} {}", asked.method, asked.path);
        let trick = {
            let mut tricks = self.tricks.lock().unwrap();
            let at = tricks.iter().position(|(part, _)| line.contains(part));
            at.and_then(|at| tricks.remove(at)).map(|(_, trick)| trick)
        };
        let says = match trick {
            Some(Trick::Answer(says)) => says,
            Some(Trick::HangUp) => return None,
            Some(Trick::DoAndHangUp) => {
                app.lock().unwrap()(&asked);
                return None;
            }
            None => app.lock().unwrap()(&asked),
        };
        let mut head = format!(
            "HTTP/1.1 {} X\r\nContent-Length: {}\r\nConnection: close\r\n",
            says.status,
            says.body.len()
        );
        for (name, value) in &says.headers {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        stream.write_all(format!("{head}\r\n").as_bytes()).ok()?;
        stream.write_all(&says.body).ok()
    }
}

pub(crate) fn decode(text: &str) -> String {
    crate::workflow::percent_decode(&text.replace('+', " ")).unwrap_or_else(|| text.into())
}

pub(crate) fn pairs(text: &str) -> Vec<(String, String)> {
    text.split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(name), decode(value))
        })
        .collect()
}

fn read(stream: &mut std::net::TcpStream) -> Option<Asked> {
    let mut bytes = Vec::new();
    let mut part = [0; 8192];
    let end = loop {
        if let Some(end) = bytes.windows(4).position(|end| end == b"\r\n\r\n") {
            break end;
        }
        let count = stream.read(&mut part).ok().filter(|count| *count > 0)?;
        bytes.extend_from_slice(&part[..count]);
    };
    let head = String::from_utf8(bytes[..end].to_vec()).ok()?;
    let mut lines = head.lines();
    let mut words = lines.next()?.split(' ');
    let (method, target) = (words.next()?.to_string(), words.next()?.to_string());
    let headers: HashMap<String, String> = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.to_lowercase(), value.trim().to_string()))
        .collect();
    let length = headers
        .get("content-length")
        .map_or(0, |n| n.parse().unwrap());
    let mut body = bytes[end + 4..].to_vec();
    while body.len() < length {
        let count = stream.read(&mut part).ok().filter(|count| *count > 0)?;
        body.extend_from_slice(&part[..count]);
    }
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    Some(Asked {
        method,
        path: decode(path),
        query: pairs(query),
        headers,
        body,
    })
}

/// The part of a list between two places.
pub(crate) fn part(all: &[Value], from: usize, count: usize) -> Vec<Value> {
    all.iter().skip(from).take(count).cloned().collect()
}

/// `count` things that look alike, for lists with several pages.
pub(crate) fn many(count: usize, one: impl Fn(usize) -> Value) -> Vec<Value> {
    (1..=count).map(one).collect()
}

pub(crate) fn busy(seconds: &str) -> Says {
    let says = says(429, json!({"message": "Too many requests"}));
    if seconds.is_empty() {
        says
    } else {
        says.with("Retry-After", seconds)
    }
}
