# 1.2.0: take repeated work off people's hands

One release, built in parts. Each part has its own commits, tests and review.

## Steps without AI, and saved keys

`web_request.rs`, `web_text.rs`, `data.rs`, `keys.rs`, `alerts.rs` (`message` steps). The
workflow schema stays at version 6. The same cases run against Rust and TypeScript
(`src/test/*.json`). Values of keys live only in the credential store; everything else has
their names.

## Online services by name

`services.rs` reads OpenAPI 3 and Swagger 2 descriptions into short forms; `src/lib/services.ts`
turns a form into the request of a web step and back.

- **Where descriptions come from:** `everyday.json` and `ready.json` come with the app,
  `known.json` points to descriptions that services publish, and APIs.guru is the directory.
  What is read stays in the cache folder for 7 days, and as a fallback after that.
- **Nothing is contacted before a person asks.** A saved step reads a description by itself
  only from the first three places. Any other address waits for **Read it now**.
- **A page or redirect cannot lead into the own network.** Only an address that a person typed
  may be there.
- **A description is data of a stranger.** It cannot bring variables (`{{…}}`) or names such as
  `__proto__`, and reading one action has a fixed budget. It cannot say which key to enter.
- **A form never drops what it does not know.** Extra values of the request stay. When the
  service moved, the form steps back and the request stays as it was saved.
- **A key is reused only** for the same description, address and way to sign in.

## Apps from the public registry

`app_registry.rs` turns an entry of the official MCP registry into a command, arguments and the
names of keys. It leaves out entries with options for Node, Python or Docker, addresses in
private networks and variables that change how programs start. Programs run in one fixed
version. Nothing starts before a person saves it and presses **Check server**.
