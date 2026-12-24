# Signing the Windows app

For maintainers. People who install Orchevia read [Windows preview](./windows.md).

Without these steps nothing changes: the installer has no certificate, and the release
notes and the guide say so. With them, a release signs the app, its uninstaller and the
installer, checks every signature, and has no Windows files at all when one is wrong. Linux
and macOS releases never wait for Windows.

**No signed release has been made yet.** What is proven without an account is in
[What the checks prove](#what-the-checks-prove).

## What signing changes for people

Windows shows a verified publisher name instead of "Unknown publisher". It does not remove
every warning: Microsoft Defender SmartScreen can still ask about a new file until enough
people have used it, also with an expensive EV certificate. A trusted publisher can carry its
reputation to the next version, and unsigned files start again each time
([Microsoft](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)).

## Choose who signs

Since June 2023 the key of a public code signing certificate has to stay in certified
hardware, so a certificate file in a GitHub secret is no option. Both ways below keep the key
in a cloud service. GitHub proves who it is with a short token (OpenID Connect), so there is
**no password to store or renew**.

|               | Azure Artifact Signing (first choice)                                                                                                                                                                                                                                                                                         | Your own certificate in Azure Key Vault                                                                                                                                                                                                                                                                            |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Who can apply | Organizations and individuals in the countries of [Microsoft's list](https://learn.microsoft.com/azure/artifact-signing/quickstart#prerequisites). In December 2026 individuals must be in the USA or Canada. The list for organizations also has the EU, the United Kingdom and some more countries. Read it before you pay. | Whoever a certificate authority accepts. It checks the person or the company.                                                                                                                                                                                                                                      |
| Cost          | A monthly price, see [Artifact Signing pricing](https://azure.microsoft.com/pricing/details/artifact-signing/). Microsoft says it [starts at $9.99 a month](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation) (page of August 2026). It needs a paid Azure subscription, not a free trial.  | The price of the certificate at the authority you choose, plus [Key Vault Premium](https://azure.microsoft.com/pricing/details/key-vault/). Certificates issued since March 2026 last [460 days at most](https://cabforum.org/2025/11/17/ballot-csc-31-maximum-validity-reduction), so this comes back every year. |
| Certificate   | Microsoft makes and renews it. It lasts three days, and the timestamp keeps signatures valid.                                                                                                                                                                                                                                 | You order, install and renew it. Choose RSA in an HSM key (`RSA-HSM`).                                                                                                                                                                                                                                             |
| Time          | Microsoft checks the identity first. It names 1 to 30 business days for an organization.                                                                                                                                                                                                                                      | Depends on the authority.                                                                                                                                                                                                                                                                                          |

A third way for open source projects is [SignPath Foundation](https://signpath.org/terms). It
is free, but the certificate names SignPath Foundation as the publisher, a person approves
every release by hand, and it works with its own build connection. The workflow does not
support it. It would replace the `windows-sign` job.

## Set it up

### 1. The signing service

**Artifact Signing.** Follow [Microsoft's quickstart](https://learn.microsoft.com/azure/artifact-signing/quickstart):
register the resource provider, create an account, have your identity checked, then create a
certificate profile of the type **Public Trust**. Note the account name, the profile name and
the endpoint of the region, such as `https://weu.codesigning.azure.net`.

**Key Vault.** Create a vault of the Premium kind, make a certificate request with an
`RSA-HSM` key in it, give the request to the certificate authority, and merge its answer.

### 2. An identity for the release

1. In Microsoft Entra ID, register an application. It needs no password.
2. Add a **federated credential** for GitHub Actions with the organization or user `iazaran`,
   the repository `orchevia`, the entity type **Environment** and the name `windows-signing`.
   Its subject is then `repo:iazaran/orchevia:environment:windows-signing`.
3. Give the application only the right to sign: the role **Artifact Signing Certificate
   Profile Signer** on the certificate profile, or **Key Vault Reader** and **Key Vault Crypto
   User** on the vault.

### 3. The environment in GitHub

In the repository, open **Settings → Environments** and create `windows-signing`. Under
**Deployment branches and tags** allow only tags that match `v*`. You can add yourself as a
required reviewer: every signature then waits for your approval. Linux and macOS do not wait.

### 4. The variables

Open **Settings → Secrets and variables → Actions → Variables**. None of these values is a
secret.

| Variable                             | For              | Value                                                                                                                                                     |
| ------------------------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AZURE_CLIENT_ID`                    | both             | Application (client) ID from step 2.                                                                                                                      |
| `AZURE_TENANT_ID`                    | both             | Directory (tenant) ID.                                                                                                                                    |
| `WINDOWS_SIGN_PUBLISHER`             | both             | The exact name on the certificate (its Common Name). Capital letters count.                                                                               |
| `WINDOWS_SIGN_ENDPOINT`              | Artifact Signing | Endpoint of the region of the account.                                                                                                                    |
| `WINDOWS_SIGN_ACCOUNT`               | Artifact Signing | Account name.                                                                                                                                             |
| `WINDOWS_SIGN_PROFILE`               | Artifact Signing | Certificate profile name.                                                                                                                                 |
| `WINDOWS_SIGN_KEY_VAULT_URL`         | Key Vault        | Address of the vault, such as `https://example.vault.azure.net`. Do not set `WINDOWS_SIGN_ENDPOINT` too.                                                  |
| `WINDOWS_SIGN_KEY_VAULT_CERTIFICATE` | Key Vault        | Name of the certificate in the vault.                                                                                                                     |
| `WINDOWS_SIGN`                       | both             | Set it to `true` **last**. The next release is signed. `false` or no value gives an unsigned preview again. Any other value stops the Windows build only. |

The signature for updates inside the app is something else. It uses
`TAURI_SIGNING_PRIVATE_KEY`, which the other systems need too, and works with and without a
certificate.

### 5. The first signed release

1. Push the tag as always. When a value is missing, **Build the Windows preview** stops in its
   first step and names it.
2. Download the installer on a real Windows 11 computer. Open **Properties → Digital
   Signatures**: it has to show the publisher and a timestamp.
3. Install it over the version before. Check that workflows and runs are still there.
4. Read the Windows part of the release notes. It follows from what the release did.
5. Then correct the sentences about "no certificate" in the [guide](./windows.md), the
   [README](../README.md) and [Install and recover](./install-and-recover.md).

## What the release does

1. `windows-build` compiles the app and tries the unsigned installer. It has no identity.
2. `windows-sign` gets only the finished app. It signs in to Azure for the environment
   `windows-signing`, packages the app again and signs with
   [Microsoft's Sign CLI](https://github.com/dotnet/sign)
   (`scripts/package-windows.ps1`, `scripts/sign-windows.ps1`). Tauri calls the script for the
   app, the parts of the installer, the uninstaller and the installer.
3. The same job checks the installer, the installed app and the uninstaller: a valid
   signature, the exact publisher and a timestamp. Then it installs, starts, uses and removes
   the app. A failure stops here. The unsigned installer is never used instead.
4. `windows-update` writes the checksum, signs the finished file with the update key, and
   checks that signature with the public key of the app.
5. `windows-publish` adds the files. `latest-windows.json` comes last, so copies hear of an
   update only when it is there.

To use another signing service, change the one command in `scripts/sign-windows.ps1`.

## What the checks prove

- Every pull request that touches this runs the scripts with stand-ins
  (`scripts/windows-signing.test.mjs`): a wrong publisher, a missing timestamp, a changed file
  and a refused request all stop, and the file stays as it was.
- The [Windows workflow](../.github/workflows/windows.yml) packages the app on Windows with a
  certificate that it makes itself, and checks the installer, the app and the uninstaller in
  the same way. It also runs the installer the way the app does for an update.
- Not proven: the sign-in to Azure, the signing service, and what SmartScreen shows. Only the
  first signed release can show them.

## When it fails

- **AADSTS70021 or "no matching federated identity"**: the subject in step 2 does not name the
  environment `windows-signing`.
- **403 while signing**: the role is missing, it is on another profile, or the endpoint belongs
  to another region.
- **"is signed by … not by …"**: `WINDOWS_SIGN_PUBLISHER` is not exactly the name on the
  certificate.
- **To go back**: set `WINDOWS_SIGN` to `false`. Open the run of the release and run the job
  **Build the Windows preview** again. The Windows jobs after it follow, and the Linux and
  macOS files stay as they are. Or wait for the next release.

A lost or misused identity is stopped by deleting the federated credential in Entra ID. If a
wrong file was signed, have the certificate revoked at Microsoft or at your authority.
