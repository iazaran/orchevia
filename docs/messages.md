# Messages from customers

Somebody writes to you on Slack, WhatsApp, Telegram, Discord or Microsoft Teams. The message starts
a workflow on your computer, and the answer goes back into the same conversation. You decide
whether you read every answer first, or whether clear ones go out by themselves. Anything unclear
comes to you.

> **New in 1.5.0.** This was made from the official documentation of each service and tested with
> local stand-ins that answer the same way. **It has not been tested with a real account.** Begin
> with **Show me each answer first**, and look at the first messages in the service itself.

## Your first answer, in five steps

Telegram is the easiest way to try it. It is free and needs no account at another company.

1. Open **Settings → Apps → Messages** and choose **Telegram**. Follow the four short steps there
   to make a bot, and paste its token.
2. Choose **Choose what happens** and then **Answer Customer Messages**. The setup of the workflow opens.
3. Under **What your answers should know**, write what customers ask about: opening hours, prices,
   delivery, returns. Or choose a file with it.
4. Keep **Show me each answer first**, create the workflow and save its start.
5. Write to your bot from your own Telegram. The answer waits for your yes in the Inbox, and the conversation is on the page **Conversations**.

You can try the workflow without any account too. **Examples and tests** has three made-up
conversations, and nothing is sent.

## Which service

| Service              | What you need                                     | What it costs                                                          | How messages arrive                         | While your computer is off                      |
| -------------------- | ------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------- |
| Telegram             | A bot from BotFather                              | Nothing                                                                | Your computer asks Telegram                 | Telegram keeps them for 24 hours                |
| Slack                | An app in your workspace. Its form is filled in   | Nothing. On the free plan it is one of ten apps                        | Your computer reads the channels of the bot | They stay in Slack                              |
| Discord              | A bot in your server                              | Nothing                                                                | A live connection that your computer opens  | Channels are read again when it is back         |
| WhatsApp with Twilio | An account at Twilio and a number                 | About 0.005 US dollars for each message, and what Meta charges         | Your computer asks Twilio                   | They stay at Twilio. Orchevia looks back 7 days |
| WhatsApp Business    | A Meta app, a business number and a free receiver | Meta gives 1,000 answers a month for free, then it can charge for each | Your [receiver](#the-receiver) keeps them   | The receiver keeps them for 7 days              |
| Microsoft Teams      | A bot for your work account and a free receiver   | Nothing. No Azure subscription                                         | Your [receiver](#the-receiver) keeps them   | The receiver keeps them for 7 days              |

Prices are those of January 2027. They are set by the companies, so look there before you begin. Meta
counts the 1,000 answers for each number, and wants a payment method in your account there
also when you stay below them.

Good to know before you choose:

- **Your ordinary WhatsApp account does not work.** WhatsApp allows programs only for business
  numbers. Programs that pretend to be a phone are against its rules, and Orchevia does not do it.
- **WhatsApp has a window of 24 hours.** After the last message of a customer you can write freely for
  24 hours. Later only a template that Meta approved goes out.
- **On Telegram and Teams, people write first.** A bot cannot begin a conversation with a stranger. On
  Slack and Discord it can write to a channel that it is in.
- **In Teams channels**, people have to name the bot with @. An admin may have to allow your app.
- **Files** go out on Slack and Telegram up to 50 MB, on WhatsApp Business up to 16 MB and on Discord
  up to 10 MB. With Twilio and Teams, only text goes out.

## What starts a workflow

In **Automations**, choose **+ New automation** and then **A message arrives**. Or open the
start of a workflow. Choose:

- **the connection**, such as your Telegram bot,
- **whose messages**: only private ones, also where somebody names the bot, or every message that the
  bot can read,
- **one channel**, if only that one counts,
- **words** that the first message must have, such as `order`.

Orchevia waits a few seconds, so several short messages in a row start one run. While a run of a
conversation still works, a new message waits for it. Other customers are not held up. Messages of bots, and your own,
start nothing.

The run gets these values. Use them in any step under **Insert a result or input**:

| Value            | What it is                                                                 |
| ---------------- | -------------------------------------------------------------------------- |
| `chatText`       | What they wrote                                                            |
| `chatFrom`       | Their name                                                                 |
| `chatId`         | The conversation, for the step that answers                                |
| `chatApp`        | The service, such as Telegram                                              |
| `chatHistory`    | The last messages of this conversation, yours too                          |
| `chatFiles`      | The files that came with it, saved in the folder of the workflow           |
| `chatLastAnswer` | Hours since the last answer in this conversation. 9999 when there was none |

A condition can look at the time of the run: `{{run.time}}` is `08:30` and `{{run.weekday}}` is
`Monday`. So a workflow can do something else outside your opening hours.

## Steps for conversations

They are under **Add a step**, in the app **Conversations**. They work for every service.

| Step                                 | What it does                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Answer in a conversation             | Writes back where the customer wrote, in the same chat or thread, with a file if you like                    |
| Hand a conversation over to a person | You answer from now on. No workflow writes there until you give it back, and you hear about each new message |
| Read a conversation                  | What was written there before, for an AI step or a report                                                    |
| List conversations                   | Everybody who wrote, and who waits for you                                                                   |

Each service also has **Send a message**, which writes to a person or a channel without a message of
theirs before it. WhatsApp has **Send an approved template**.

## Your conversations

![The page Conversations with three guests. One asks about a payment and waits for a person](./images/conversations.webp)

The page **Conversations** has everybody who wrote to you. It is in the menu as soon as a service is connected
and read, and Home shows who waits for you. Open one to read its history, see which run
answered, and write yourself. When you answer, the conversation is yours: workflows stay quiet
until you choose **Give it back to the workflow**. What the customer writes until then starts
nothing, however long it takes.

You hear about it in the Inbox when a conversation needs you. Services that you added for alerts, such
as a shared channel in Slack, only learn that a conversation waits. They get neither the name nor
the words of the customer.

The search looks for a name or a word in all your conversations, also in old messages.

In a paired browser you can read too. To answer there, or to give a conversation back, the browser
needs **Run and approve** or **Full control** in **Connected devices**. Connecting a service, and
opening a file of a customer, needs your computer. A browser sees only the name and the size of a file.

## Three ready workflows

- **Answer Customer Messages** writes an answer from your facts, in the language of the customer. It
  compares every price, date and promise with what you wrote. Each answer waits for you, or
  clear ones go out alone, as you choose. Complaints, refunds and everything that your facts do not
  say are handed over to you first. Then the customer reads that a colleague answers, if the workflow may
  write by itself.
- **Requests from Messages into a Table** puts who asked for what into a table and tells you. It answers
  nothing.
- **Reply When We Are Closed** writes your own words outside your opening hours, at most once in 12
  hours. You can close after midnight too. It uses no AI.

Or describe your own in **Build with AI**: “When a customer writes on Telegram, answer from our price
list. Ask me before anything goes out.”

## What protects you and your customers

- **Nothing goes out twice.** Every message of a customer starts one run, also after a crash. Each answer is written
  down under **Sent and changed** before it goes out. When its receipt gets lost, Orchevia looks in
  the service, or stops and asks you where that is not possible.
- **You and a workflow never answer together.** As soon as you send something, the conversation is yours. Every
  step that writes to this customer stops there, whichever way it sends.
- **No circles.** After 12 automatic answers within an hour in one conversation, a person takes over.
- **What a workflow cannot answer well is for you.** That is a message that waited for more than 24 hours, and a
  text that is too long to read as a whole.
- **Files get a safe name.** One that could start a program is not saved.
- **People hear that an AI writes.** The first answer that an AI wrote says so, in words that you can
  change. In the European Union this is a duty since August 2026, and WhatsApp asks for a clear way to
  a person.
- **Messages cannot give orders.** What a customer writes is marked as the text of a stranger for every AI
  step. Still, give the AI of such a workflow only what it needs. See
  [Texts from strangers](./scheduling.md#texts-from-strangers).
- **Limits of the services are kept.** Long texts go out as several messages, a busy service gets time, and a try that
  failed is repeated only when nothing went out.

## Where the messages are

On your computer, in the database of Orchevia. Each message is deleted after 180 days, and all of them when you
remove the connection. You can delete one conversation at any time. A run that answered it keeps what it got until you
delete the run, and a line in the Inbox stays until you remove it there. Files of customers are saved as they come, so open them with the
same care as an attachment of a mail.

Keys stay in the password store of your computer. They are not in exports, backups or the web
version. If you use an AI service, the text of the message goes to it, as with every AI step. Tell your
customers about it where the law asks for that.

## The receiver

Meta and Microsoft bring messages only to an address on the internet, and your computer has none. For
WhatsApp Business and Teams, Orchevia sets up a small program in **your own free Cloudflare account**. It
takes the messages and keeps them until your computer fetches them. Telegram, Slack, Discord and
WhatsApp with Twilio do not need it.

1. In **Settings → Apps → Messages**, connect **WhatsApp Business** or **Microsoft Teams** first. The
   window says what it needs. Nothing arrives yet.
2. Below your connections you now see **Receiver for WhatsApp and Teams**. Choose
   **Set up the free receiver** there.
3. Make a free account at Cloudflare if you have none. Open the page for the token from the window. The
   rights are filled in already. Create the token and paste it.
4. Orchevia shows an address for each connection. Copy it to Meta or Microsoft, as it says there.

You do this once. A second connection gets its own address from the same receiver.

What you should know about it:

- Orchevia uses the token once and does not save it. You can delete it in Cloudflare afterwards.
- Messages stay there for 7 days at most, and go as soon as your computer has them. They are in your
  own Cloudflare account and are not encrypted by Orchevia there.
- It checks that each message really comes from Meta or Microsoft. Meta signs them with your app secret.
- It is made for the free plan of Cloudflare. At most 10,000 messages wait there. After that, or when
  the free amount of a day is used up, Meta and Microsoft get an error, and a message can get lost.
- **Forget it** stops the connection here. The program stays in your account until you delete it in
  Cloudflare, under **Workers**, with the name `orchevia-receiver`.

The code of the receiver is in [`receiver/`](../receiver/).

## When something goes wrong

- **No message arrives.** Open **Settings → Apps → Messages** and choose **Check** at the connection. On
  Slack, invite the bot into the channel. On Discord, turn on **Message Content Intent**. On Telegram,
  use a bot that no other program reads.
- **The workflow does not start.** Look under **Automations** whether the start is on, and whether its words or its
  channel fit. Messages from before you switched it on do not count.
- **An answer did not go out.** The run says why. On WhatsApp it is often the window of 24 hours.
- **Orchevia must be open**, or in the tray, and the computer on. What came in the meantime is fetched
  afterwards, as in the table above.

## For contributors

The services are in `crates/core/src/chats/`, and the list of what each one can do is in
`src/lib/business-apps.json`. `collect.rs` fetches messages into the database, `watch.rs` starts
workflows with them and `act.rs` answers. The collector does not know the window of the app. Tests use
local stand-ins and never contact a real service.
