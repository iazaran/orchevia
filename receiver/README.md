# The receiver

WhatsApp and Microsoft Teams bring messages only to a public HTTPS address. Orchevia
runs on your own computer, which has none. This small
[Cloudflare Worker](https://developers.cloudflare.com/workers/) in **your own** free
Cloudflare account keeps each message until your computer takes it, for seven days at
most. Orchevia has no server in between.

Orchevia sets it up by itself: you make a token at Cloudflare from a prepared link and
paste it once. Orchevia uses it for the setup and does not keep it. The rest of this
page is only for people who rather do it by hand.

## By hand

You need [Node.js](https://nodejs.org/) and a Cloudflare account. In this folder:

```bash
npx wrangler deploy
openssl rand -hex 32            # makes the key
npx wrangler secret put KEY     # paste the key here
```

The key must have at least 32 characters. Without one the receiver answers every request
with the error 503. Keep the key like a password: whoever has it can read the messages
that wait.

Check it with the address that `wrangler deploy` shows:

```bash
curl -H "Authorization: Bearer YOUR_KEY" https://orchevia-receiver.YOUR_NAME.workers.dev/check
# {"ok":true,"version":1,"waiting":0}
```

## Good to know

- One secret opens it. The address for Meta or Microsoft and the word that Meta asks for
  follow from it, and neither gives the key away.
- It keeps the text of a message and three headers: `authorization`,
  `x-hub-signature-256` and `content-type`. Your computer needs them to check who sent
  the message. A receiver logs nothing.
- One message has at most 256 KB, and at most 10,000 wait. After that the sender gets an
  error and can try again later.
- What it uses of Cloudflare's free plan is at the top of [`receiver.js`](./receiver.js).
- To remove it, delete the Worker `orchevia-receiver` in the Cloudflare dashboard. That
  also deletes the messages that wait.

`node --test receiver/receiver.test.mjs` runs its tests, and so does `pnpm check`.
