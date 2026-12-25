# E-invoices

An e-invoice is a file that a program can read exactly. Every amount, date and account number has
its own place in it. More and more countries ask companies to send and accept them. Since 1.2.0
Orchevia reads, checks, compares, makes and sends them. No AI takes part, nothing is guessed, and
the files stay on your computer until you send one.

## Start with the ready workflow

Take **Check E-invoices from a Folder** under **Templates** and choose a folder. Put an e-invoice
into it, for example from a mail. Then:

1. Orchevia reads and checks it.
2. A good one gets a row in the table `Invoices.csv`, once.
3. One with a problem waits in **Inbox → Entries for your tables**, with the reason. You decide.
4. You get a message that says what was found.

## Which files it reads

| File                     | What it is                                                                 |
| ------------------------ | -------------------------------------------------------------------------- |
| **UBL 2.1** (`.xml`)     | Invoice and credit note. The Peppol network uses it                        |
| **CII** (`.xml`)         | The other European form, for example of XRechnung                          |
| **Factur-X and ZUGFeRD** | A PDF that a person can read, with the same invoice as data in it (`.pdf`) |

- An ordinary PDF or a photo is not an e-invoice. The step says so and does not read the amounts from
  the page. Let an AI step do that, and check what it says.
- A PDF with a password, a damaged file, or an e-invoice of a kind that Orchevia does not know is
  told by name, and the other files go on.
- For a PDF, Orchevia reads only the data in it. It cannot see whether the page shows the same.
- A file can have up to 25 MB, and one step reads up to 200 files.

## Read and check

Choose **Read an e-invoice** or **Check an e-invoice** when you add a step. Both are the same step.
Say which file, or which folder. **Try it with an e-invoice** shows at once what it finds in a file
that you choose or in a text that you paste.

Each e-invoice gets one of four results:

| Result              | What it means                                                      |
| ------------------- | ------------------------------------------------------------------ |
| **Everything fits** | None of the checks below found something                           |
| **Needs a look**    | It is allowed, but a person should see it, such as a new account   |
| **Breaks a rule**   | A rule is broken. The sentence has the official number of the rule |
| **Not read**        | It is no e-invoice, or it is damaged                               |

A sentence names the place and both numbers, for example: the lines add up to 813.93, and the
invoice says 814.93 (BR-CO-10).

An amount that is not a plain number, or two values where only one is allowed, is told and left
empty. It is never repaired.

### Compare with your order or delivery

Give the step what you expected, as JSON or a table, from an earlier step. Names such as `Order`,
`Supplier`, `Currency`, `Net`, `VAT`, `Gross`, `Item`, `Quantity` and `Price` are known. The step
finds the order by the number on the invoice and tells what is different: a price, a quantity, a
line that you did not order or that is missing, another supplier, currency or account.

- An amount in another currency never fits, also when the number is the same. `50 USD` is not `50 EUR`.
  The currency can also stand in its own field, for the order or for one line, a freight or a discount.
- When you ordered the same thing at two prices, each price has its own quantity.
- Sums count too when they stand in each row of a table with lines. When nothing says whether a sum that
  is the same in several rows is one total or one for each row, you are asked to look. A column with the name
  `Order total` is always the total of the order. The invoice has to have the same total, with or without VAT.
- When the order says two things about the same value, such as two totals or two currencies, you are asked to
  look. Orchevia does not choose one.

When it is not clear which order an invoice is for, the step asks and does not choose. It also does
not say who is right.

### A new bank account

Choose the table with your earlier invoices. When a supplier suddenly has another account than on
the last invoice, the invoice needs a look. This can be a real change or a fraud. Call the supplier
with a number that you know already, not one from the invoice.

The table needs a column for the supplier (`Supplier` or `Supplier VAT`) and one for the account
(`Account`). The first invoice of a supplier has nothing to compare with. When you know the supplier and
no earlier invoice has an account, the step says that the account is new. It says so
also when the invoice itself is the one that is in the table without an account. An account counts as known once
another invoice with it is in your table. Until then each further invoice with it needs a look too, also in
the same run.

### Use the result

The result is JSON with `summary` and `invoices`. Each entry has `file`, `result`, `kind`, `number`,
`date`, `due`, `supplier`, `supplierVat`, `customer`, `order`, `currency`, `net`, `vat`, `amount`,
`toPay`, `account`, `reference`, `lines`, `problems` and `toCheck`.

- **Keep records in a table** takes it as it is. What needs a look waits there, also when all the
  fields are filled in. Two companies with the same name are two suppliers when their VAT numbers are
  different. When a known company comes with its name written in another way, you see the difference and
  decide, so no second row is added by itself. A row without a VAT number is found by the name.
- `{{node.<step>.summary}}` is a sentence such as `2 files: 1 is good, 1 is wrong.`
  `{{node.<step>.details}}` says what to look at, and `{{node.<step>.problems}}` is how many
  sentences there are. Use `problems` in a condition: `0` means that everything fits.

What stands in an e-invoice comes from others. When you give it to an AI step, it is marked as text of
strangers.

## What is checked

Orchevia follows the validation files of [EN 16931](https://github.com/ConnectingEurope/eInvoicing-EN16931)
1.3.17 and [Peppol BIS Billing 3.0](https://docs.peppol.eu/poacc/billing/3.0/) 3.1.0. **This is a help,
not a certificate.** A file that passes here can still be refused by the service, the authority or the
company that gets it.

| Rules                                                   | What they are about                                                                                                                                                                     |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BR-01` to `BR-65`                                      | What must be there: all rules with these numbers that the files of version 1.3.17 have                                                                                                  |
| `BR-CO-03`, `04`, `09` to `20`, `26`                    | The sums, and what belongs together. `21` to `24` are told as `BR-33`, `38`, `42` and `44`, which say the same                                                                          |
| `BR-S`, `Z`, `E`, `AE`, `IC`, `G`, `O`, `AF`, `AG`, `B` | The kinds of VAT, their rates and their sums                                                                                                                                            |
| `BR-DEC`                                                | No more than two digits after the point in sums                                                                                                                                         |
| `BR-CL`                                                 | Codes for countries, currencies, units, payments and more. `07`, `08` and `26` are not checked: the codes for an attached object, for the kind of a note, and for the place of delivery |
| `UBL-SR-12`, `18`, `44`, `47`                           | Places in a UBL file that may be used once                                                                                                                                              |
| `PEPPOL-EN16931`                                        | The extra rules of Peppol, when the invoice follows them or when you choose them in the step. The code lists `CL001` to `CL007` are told as `BR-CL`                                     |
| `PEPPOL-COMMON`                                         | Check digits of company numbers in several countries                                                                                                                                    |

Not checked:

- **National rules**: those for Germany (also the ones of XRechnung), France, Italy, Denmark, Sweden,
  Norway, the Netherlands, Greece and others.
- The order and the names of all elements in the file (XML Schema), and most `UBL-SR`, `UBL-CR` and
  `UBL-DT` rules.
- Check digits of Italian and Luxembourg numbers.
- For a CII file with the Peppol rules: `R002` for the kind of note, `R006`, `R043`, `R080`, `R100`, `R101`
  and `F001`.
- `BR-CO-05` to `BR-CO-08`: whether a code and a text for a reason say the same. A program cannot tell.

Good to know:

- The official rules allow small differences, and so does Orchevia: up to 1.00 for the VAT of one rate
  (`BR-CO-17`), and up to 0.02 for a line with the Peppol rules.
- **Factur-X EXTENDED** may hold more than EN 16931 allows. There most findings only need a look.
- **Factur-X MINIMUM and BASIC WL** have no lines, so there is less to check.

## Make an e-invoice

Choose **Make an e-invoice** when you add a step. Write down your company once in the step. Everything
else comes from the result of an earlier step, as JSON or as a table with one row for each line:

```json
{
  "number": "2027-001",
  "date": "2027-01-04",
  "due": "2027-02-03",
  "customer": {
    "name": "Atelier Noord BV",
    "vat": "BE0777712346",
    "peppol": "0208:0777712346",
    "address": {
      "street": "Kaai 7",
      "postcode": "2000",
      "city": "Antwerpen",
      "country": "BE"
    }
  },
  "lines": [
    { "name": "Design", "quantity": 2, "unit": "hours", "price": 50, "vatRate": 21 }
  ]
}
```

- The step works out the sums and the VAT. When your data has a sum too and it is different, nothing is
  saved and you read both numbers. In a table with one row for each line, a sum can stand in one row or in
  all of them.
- An amount of VAT in your data, such as `vatAmount` or a column `Montant TVA`, is compared with
  the VAT that the step works out. It is never read as the rate. A bare `VAT` with a number over
  30 and no percent sign looks like an amount, and so does one with a currency of its own, such as
  `vatCurrency`. The step then asks you to give it a clear name.
- When your data has two lists of lines that differ, nothing is saved, and the step names both. An empty
  list beside a filled one differs too.
- An amount with another currency than the invoice, such as a price of `50 USD` in an invoice in euros, is
  not taken over. The step names it and saves nothing.
- When two fields say different things about the same value, such as `price` and `priceAmount` or two
  currencies, nothing is saved and you read both.
- It says what is missing. It never makes up a number, a date or a rate.
- The finished file goes through the same checks as an invoice from others. With a broken rule, no file
  is saved.
- The kinds are **UBL for the Peppol network** and **CII with the European rules**.
- **Orchevia does not make Factur-X or ZUGFeRD PDFs.** It reads them.
- Orchevia does not know which VAT applies to your sale. Ask your accountant.

The file never replaces another one. It gets a number when the name is used already, and **Undo file
changes** takes it back.

## Send an e-invoice

E-invoices for companies travel through the [Peppol network](https://peppol.org). To send there you
need an account at a service that is part of it. Orchevia is not such a service and has no account for you.

Choose **Send an e-invoice** when you add a step, then your service:

| Service       | What you need                                                                             |
| ------------- | ----------------------------------------------------------------------------------------- |
| **Peppyrus**  | An account and its API key                                                                |
| **Recommand** | An account, an API key with its secret, and the id of your company there                  |
| **Billit**    | An account, an API key and your PartyID. Billit gives a key only for your own bookkeeping |

Your key goes into **Settings → Keys** and only to the website of that service. For another service, use
**Web page or service**, switch on **This is about an e-invoice** under the technical request, and
write `{{invoice.xml}}` or `{{invoice.base64}}` where the file goes. A service that wants the file as an
upload (multipart) does not work yet.

- **It is checked first**, always with the Peppol rules. An e-invoice that breaks a rule is not sent.
- **An approval shows it**: number, customer, amount and where it goes. Your yes is for exactly this file.
  When the file changes, you are asked again.
- **It is never sent twice.** The same file goes to the same address once, also from another run or
  another workflow. When the answer of the service got lost, the step stops. Look at the page of the
  service, then say in **Inbox → Sent and changed** whether it is there.
- The number that the service gave is in the line under **Sent and changed**.
- **Try it now** is off for such a step, because it would really send.
- A rehearsal checks the e-invoice and shows what it would send.

That the service took the e-invoice does not mean yet that your customer got it. Look at the page of the
service, or ask it with a second step.

These steps were built from the public descriptions of the services and tested with a stand-in on the
own computer, not with a real account. Try your first one with the test place of the service, if it has one.

### Can this company receive e-invoices?

Find **Peppol Directory** under **Find a service by name**. It needs no key. Search for the Peppol address
of the company, such as `iso6523-actorid-upis::0208:0777712346`, or for its name and country.

Being in the directory is voluntary in many countries. A company that is not there can still receive
e-invoices, so ask it. The directory takes at most two questions in a second.
