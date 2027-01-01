# Sign in to Outlook and Microsoft 365

Orchevia can wait for mails in an Outlook mailbox and write reply drafts there. For that, a person
signs in at Microsoft. Microsoft allows this only for a registered application, and only the owner
of a program can register it. This page is for that owner, and for administrators who want to use a
registration of their own company. What people do in the app is in
[Start by mail](./scheduling.md#outlook-and-microsoft-365).

> **State in 1.2.0.** Everything was tested against a stand-in for Microsoft on the same computer,
> never with a real account. Do the [first real test](#first-real-test) before you offer it to
> people. Without an application ID, the app says that it cannot sign in to Microsoft yet and names
> what works instead.

## Register the application

You need an account that may register applications in a Microsoft Entra directory (role
**Application Developer** or higher). Use a directory of the project and not a private one, because
the registration belongs to it.

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com). With more than one
   directory, choose the right one with the **Settings** icon.
2. **Entra ID → App registrations → New registration**.
3. **Name**: `Orchevia`. People read it on the page where they say yes.
4. **Supported account types**: **Any Entra ID Tenant + Personal Microsoft accounts**. Every other
   choice locks out private Outlook.com accounts or other companies.
5. **Register**. Copy the **Application (client) ID** from **Overview**.
6. **Manage → Authentication → Redirect URI configuration → Add Redirect URI → Mobile and desktop
   applications**. Under **Custom redirect URIs** enter exactly `http://localhost`, without a port
   and without a path, then **Configure**. Do not choose _Web_ or _Single-page application_:
   the sign-in would fail. Microsoft ignores the port for this address, and Orchevia uses a free one
   each time.
7. **Manage → API permissions → Add a permission → Microsoft Graph → Delegated permissions**:

   | Permission                            | Why                                                           |
   | ------------------------------------- | ------------------------------------------------------------- |
   | `Mail.ReadWrite`                      | Read mails and write drafts. There is no smaller one          |
   | `User.Read`                           | Name and address of the mailbox. It is there already          |
   | `offline_access`, `openid`, `profile` | Stay signed in, and check that the answer is for this sign-in |

   The [business apps](./business-apps.md) of Microsoft ask for one more when a person first uses
   them, and never before. Add these too, so that administrators see and can allow them:

   | Permission                              | Why                                                 |
   | --------------------------------------- | --------------------------------------------------- |
   | `Files.ReadWrite`                       | Excel and OneDrive: the files of the person         |
   | `Files.ReadWrite.All`, `Sites.Read.All` | SharePoint: files of sites that the person can open |
   | `Calendars.ReadWrite`                   | Outlook calendar: list and add appointments         |
   | `Tasks.ReadWrite`                       | Microsoft To Do: list and add tasks                 |

   Do **not** add `Mail.Send`. Orchevia never sends from a mailbox, and never asks for it.

8. Create **no** secret and **no** certificate. A program on the computers of people cannot keep
   one. The sign-in is protected by a proof that is new each time (PKCE).

## Put the ID into the builds

The ID is public: everybody sees it in the address of the sign-in page. It is therefore a
**variable** of the repository and not a secret.

1. In GitHub, open **Settings → Secrets and variables → Actions → Variables → New repository
   variable**.
2. Name: `ORCHEVIA_MICROSOFT_CLIENT_ID`. Value: the application (client) ID, such as
   `00001111-aaaa-2222-bbbb-3333cccc4444`.
3. The next release has it. `.github/workflows/release.yml` gives it to the builds for Linux, macOS
   and Windows, and the Rust core reads it while it is compiled. An empty or malformed value counts
   as none.

For a build on your own computer:

```bash
ORCHEVIA_MICROSOFT_CLIENT_ID=<the ID> pnpm tauri build
```

Never use an ID that belongs to another program.

## Become a verified publisher

Without this step, private accounts can say yes after a warning. **People in companies mostly
cannot**: Microsoft lets them agree to more than their name only when the publisher is verified, or
when their administrator agrees for them.

You need, at no charge:

- a verified account in the **Microsoft AI Cloud Partner Program** (its Partner One ID),
- a publisher domain that you own, not one that ends in `.onmicrosoft.com`, and that fits the email
  address of the partner account,
- the registration in a directory with a work account, and a sign-in with a second factor,
- the role _Application Administrator_ or _Cloud Application Administrator_ there, and _Microsoft AI
  Cloud Partner Program Admin_ or _Accounts Admin_ in Partner Center.

Then: **App registrations → Orchevia → Branding & properties**. Set the publisher domain, choose
**Add Partner ID to verify publisher**, enter the ID and press **Verify and save**. Add the links to
the privacy statement and the terms on the same page.

## Use the registration of your own company

An administrator can register Orchevia in the directory of the company, with the steps above and
**Single tenant only**. People then open **Settings → Apps → Outlook or Microsoft 365 → Advanced**
and enter the two numbers:

- **Application ID**: from **Overview**.
- **Directory ID**: the **Directory (tenant) ID** from **Overview**, or a domain of the company. It
  can stay empty when the registration accepts other directories too.

With **API permissions → Grant admin consent**, nobody is asked one by one. Some companies allow a
sign-in only from managed computers or with other conditions. Then Microsoft refuses it, and
Orchevia shows the reason that Microsoft gives.

## First real test

Do this with an account that holds nothing important, once with a private and once with a work
account:

1. Connect the mailbox. The browser ends on a page of Orchevia that says you can close the tab, and
   the address appears under **Settings → Apps**.
2. Start again and press **Stop waiting**. Start once more and choose **Cancel** on the page of
   Microsoft. Nothing must be connected.
3. Make an automation **A mail arrives** with that mailbox. Send two mails to it and check that each
   starts one run and stays unread.
4. Let a workflow answer one of them with **Prepare a reply draft in Outlook**. The draft must be in
   the same conversation, with the right person and the right letters (try `ä`, an emoji and
   `<b>`). **Look whether Outlook quotes the first mail below the text**: the documentation of
   Microsoft does not say so. If it does, two things are more careful than they need to be: **Is it
   still there?** says that the draft was changed, and after a lost answer the step asks the person to
   look instead of finding the draft itself. `same_words` in `outlook/drafts.rs` is the place for it.
5. Press **Is it still there?**, change the draft in Outlook, and press it again. Send it, and press
   it once more.
6. Add a step for Excel, OneDrive, the calendar and To Do, one after the other. The step must ask you
   to sign in once more for each new permission and keep the ones from before. Try the reading
   actions, then add a row, a file, an appointment and a task that you can delete.
7. Remove the access at Microsoft (the page opens after **Disconnect**). Orchevia must ask you to
   sign in again, and go on where it stopped after that.

## How it works

- `crates/core/src/outlook/sign_in.rs`: the system browser opens
  `https://login.microsoftonline.com/common/oauth2/v2.0/authorize` with a new proof (PKCE, S256), a
  new `state` and a new `nonce`. The answer comes to a listener on `127.0.0.1` that takes one answer
  and ends after 10 minutes. The answer is refused when `state` or `nonce` is another one.
- What Microsoft gives back stays in the credential store of the computer (`dev.orchevia.app.mail`),
  in pieces on Windows because an entry there is limited. The database has only the name, the
  address and an ID that Orchevia makes. The paired browser gets no more than that.
- Access lasts about an hour. It is renewed before it ends, by one request at a time, and the new
  renewal is stored each time. Microsoft ends a renewal that nobody used for 90 days, and at once
  after a new password or when the access is taken away.
- `crates/core/src/outlook/tests.rs` has the stand-in for Microsoft. The addresses can only be
  changed in tests.

Sources: [register an application](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app),
[redirect addresses](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url),
[code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow),
[renewals](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens),
[verified publishers](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview),
[reply drafts](https://learn.microsoft.com/en-us/graph/api/message-createreply). Read in December 2026.
