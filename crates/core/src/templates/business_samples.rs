//! The made-up examples of the templates for a small business. All names,
//! companies and numbers are invented. Each template has one example at least
//! with something that is missing or not clear.

use super::Case;

pub(super) const WITH_SAMPLES: [&str; 29] = [
    "payment-reminders",
    "payments-match",
    "ends-soon",
    "arrivals",
    "review-answers",
    "request-table",
    "price-quote",
    "open-answers",
    "request-sorter",
    "open-questions",
    "delivery-notes",
    "late-deliveries",
    "low-stock",
    "delay-message",
    "application-table",
    "interview-questions",
    "candidate-answers",
    "job-ad",
    "guest-welcome",
    "folder-table",
    "quick-follow-up",
    "shift-handover",
    "triage-log",
    "invoice-check",
    "meeting-actions",
    "weekly-briefing",
    "answer-messages",
    "requests-from-messages",
    "reply-when-closed",
];

type Pairs = Vec<(&'static str, &'static str)>;

fn case(name: &'static str, inputs: Pairs, answers: Pairs) -> Case {
    Case {
        name,
        inputs,
        answers,
        ..Case::default()
    }
}

/// An example that reads one table.
fn rows(name: &'static str, text: &'static str) -> Case {
    Case {
        files: vec![("Table.csv", text)],
        ..case(name, vec![("table", "Table.csv")], Vec::new())
    }
}

pub(super) fn cases(template: &str) -> Vec<Case> {
    match template {
        "payment-reminders" => reminders(),
        "payments-match" => payments(),
        "ends-soon" => ends(),
        "arrivals" => arrivals(),
        "review-answers" => reviews(),
        "request-table" => requests(),
        "price-quote" => quotes(),
        "open-answers" => waiting(),
        "request-sorter" => sorted(),
        "open-questions" => questions(),
        "delivery-notes" => deliveries(),
        "late-deliveries" => late(),
        "low-stock" => stock(),
        "delay-message" => delays(),
        "application-table" => applications(),
        "interview-questions" => interviews(),
        "candidate-answers" => candidates(),
        "job-ad" => ads(),
        "guest-welcome" => guests(),
        "folder-table" => papers(),
        "quick-follow-up" => notes(),
        "shift-handover" => vec![
            case("The delivery is still waiting", vec![("notes","Till closed. Jules will call the courier by 17:00. Stockroom door still jammed.")], vec![("Write a shift handover","Done: Till closed.\nOpen: Jules to call the courier by 17:00.\nBlocked: Stockroom door jammed. Owner and deadline unknown.")]),
            case("Two different pickup times", vec![("notes","Pickup at 14:00 in the diary, 16:00 on the slip. Confirm before packing.")], vec![("Write a shift handover","Open: Confirm the pickup time before packing. Owner and deadline unknown.\nConflict: Diary says 14:00, slip says 16:00.")]),
        ],
        "triage-log" => vec![
            case("A missing input stops two checks", vec![("notes","Build line 9: missing prices.csv. Report skipped. Upload skipped.")], vec![("Identify the first actionable failure","Build line 9: missing prices.csv. The report and upload were skipped. Check that the input exists before the build, then run the build step alone.")]),
            case("Only the final error is visible", vec![("notes","Job finished with exit code 1.")], vec![("Identify the first actionable failure","Exit code 1 does not identify the failing check. Find the first error above this line before trying to reproduce it.")]),
        ],
        "invoice-check" => e_invoices(),
        "meeting-actions" => meetings(),
        "weekly-briefing" => weeks(),
        "answer-messages" => chats(),
        "requests-from-messages" => wishes(),
        "reply-when-closed" => evenings(),
        _ => Vec::new(),
    }
}

fn reminders() -> Vec<Case> {
    vec![
        rows(
            "Two late invoices, one paid, one without a due day",
            "Invoice,Customer,Email,Amount,Due,Paid\nINV-204,Ada Lind,ada@example.test,1250.50 EUR,2026-11-20,\nINV-205,Blue Harbor,office@blue-harbor.example,480.00 EUR,2026-12-01,yes\nINV-206,Tom Becker,tom@example.test,86.40 EUR,2026-12-10,\nINV-207,Pine Studio,hello@pine-studio.example,320.00 EUR,,\nINV-208,Lea Moreau,,99.00 EUR,2026-12-01,open\n",
        ),
        rows(
            "A due day that is no date, and a word that is no yes",
            "Invoice,Customer,Email,Amount,Due,Paid\nINV-31,Olive Press,office@olive-press.example,86.40 EUR,end of March,no\nINV-32,Noor Haddad,noor@example.test,45.00 EUR,2026-11-30,half\n",
        ),
        rows(
            "Everything is paid",
            "Invoice,Customer,Email,Amount,Due,Paid\nINV-40,Ada Lind,ada@example.test,75.00 EUR,2026-11-01,2026-11-03\n",
        ),
    ]
}

fn payments() -> Vec<Case> {
    let both = |name, table, bank| Case {
        files: vec![("Table.csv", table), ("Bank.csv", bank)],
        ..case(
            name,
            vec![("table", "Table.csv"), ("payments", "Bank.csv")],
            Vec::new(),
        )
    };
    vec![
        both(
            "One sure pair, one without a number, one that nobody knows",
            "Invoice,Customer,Amount,Currency,Paid\nINV-204,Ada Lind,1250.50,EUR,\nINV-205,Blue Harbor,480.00,EUR,yes\nINV-206,Tom Becker,86.40,EUR,\nINV-207,Pine Studio,320.00,EUR,\nINV-208,Lea Moreau,99.00,EUR,\n",
            "Date,Amount,Currency,Description\n2026-12-10,1250.50,EUR,Invoice INV-204 thank you\n2026-12-11,86.40,EUR,T Becker\n2026-12-11,15.00,EUR,Refund parking\n2026-12-12,-60.00,EUR,Office rent\n",
        ),
        both(
            "The same invoice paid twice, and an amount that is not clear",
            "Invoice,Customer,Amount,Currency,Paid\nINV-300,Olive Press,45.00,EUR,\nINV-301,Noor Haddad,to be agreed,EUR,\n",
            "Date,Amount,Currency,Description\n2026-12-08,45.00,EUR,INV-300\n2026-12-09,45.00,EUR,INV-300 again\n",
        ),
    ]
}

fn ends() -> Vec<Case> {
    vec![
        rows(
            "An insurance to cancel, a permit that ends, a row without a day",
            "Name,Ends,Cancel by,Who\nShop insurance,2027-03-31,2026-12-31,Ana\nParking permit,2027-01-15,,Ben\nPrinter lease,2028-06-30,2028-03-31,Ana\nWindow cleaning,soon,,\n",
        ),
        rows(
            "Nothing ends in the next weeks",
            "Name,Ends,Cancel by,Who\nShop insurance,2028-03-31,2027-12-31,Ana\nOld phone contract,2025-01-31,,Ben\n",
        ),
    ]
}

fn arrivals() -> Vec<Case> {
    vec![
        rows(
            "Two arrive, one leaves, and one day is not clear",
            "Guest,Arrival,Departure,Room,Guests,Note\nNoor Haddad,2026-12-15,2026-12-18,4,2,Arrives late\nTom Becker,2026-12-15,2026-12-16,7,,\nLea Moreau,2026-12-12,2026-12-15,2,1,Taxi at 8\nAda Lind,after the fair,2027-01-07,3,2,\nOlive Press,2026-11-01,2026-11-03,1,2,\n",
        ),
        rows(
            "A quiet day",
            "Guest,Arrival,Departure,Room,Guests,Note\nNoor Haddad,2026-12-20,2026-12-23,4,2,\n",
        ),
    ]
}

const HOUSE: &str = "We are Harbor House, a small hotel in Porto. Check-in is from 3 pm to 11 pm. Breakfast is from 7 to 10. Parking is free. I sign with Ana.";

fn reviews() -> Vec<Case> {
    let write = "Write a public answer to the review";
    let about = ("about", HOUSE);
    vec![
        case(
            "A kind review with one wish",
            vec![
                ("review", "Lovely house and very friendly people. Breakfast could start earlier. Noor"),
                about,
            ],
            vec![(write, "Dear Noor,\n\nThank you for your kind words. We are happy that you felt at home. Breakfast is from 7 to 10, and we have noted your wish for an earlier start.\n\nKind regards,\nAna")],
        ),
        case(
            "An angry review, and an answer that promises too much",
            vec![
                ("review", "The room was cold and nobody came. Two stars. Tom"),
                about,
            ],
            vec![(write, "Dear Tom,\n\nWe are sorry that the room was cold. The heating was repaired on 12 December 2026, and your next stay is free of charge.\n\nKind regards,\nAna")],
        ),
    ]
}

const BIKES: &str = "We are Wheel & Way and rent bikes in Ghent. A bike costs 18 EUR for a day. We are open from 9 to 18. I sign with Mila.";

fn requests() -> Vec<Case> {
    let (read, write) = (
        "When somebody asks for an offer",
        "Write a reply to the request",
    );
    vec![
        case(
            "A request with everything in it",
            vec![
                ("mailFrom", "Noor Haddad <noor@example.test>"),
                ("mailSubject", "Four bikes on 10 January"),
                ("mailText", "Hello, we would like to rent four bikes on 10 January 2027. What does a bike cost? Noor Haddad"),
                ("about", BIKES),
            ],
            vec![
                (read, r#"[{"date": "2026-12-14", "name": "Noor Haddad", "email": "noor@example.test", "wants": "Rent bikes", "quantity": "4", "when": "10 January 2027", "missing": ""}]"#),
                (write, "Dear Noor,\n\nThank you for your request. A bike costs 18 EUR for a day. We are open from 9 to 18.\n\nKind regards,\nMila"),
            ],
        ),
        case(
            "A request without a day, and a price that nobody confirmed",
            vec![
                ("mailFrom", "Blue Harbor <office@blue-harbor.example>"),
                ("mailSubject", "Bikes for our team"),
                ("mailText", "Do you have bikes for a team of twenty people? Is there a better price for so many?"),
                ("about", BIKES),
            ],
            vec![
                (read, r#"[{"date": "2026-12-14", "name": "Blue Harbor", "email": "office@blue-harbor.example", "wants": "Bikes for a team", "quantity": "20", "when": "", "missing": "The day"}]"#),
                (write, "Dear team of Blue Harbor,\n\nThank you for your request. For a team of twenty, each bike costs 15 EUR for a day. On which day do you need them?\n\nKind regards,\nMila"),
            ],
        ),
        case(
            "A newsletter is no request",
            vec![
                ("mailFrom", "Bike News <news@bike-news.example>"),
                ("mailSubject", "Ten routes for the winter"),
                ("mailText", "This week: warm gloves, bright lights and quiet roads."),
                ("about", BIKES),
            ],
            vec![(read, "[]")],
        ),
    ]
}

fn quotes() -> Vec<Case> {
    const PRICES: &str = "Product,Price,Currency,Unit\nOak shelf,89.90,EUR,pieces\nPine shelf,49.50,EUR,pieces\nShelf oil,12.00,EUR,bottles\nDelivery,35.00,EUR,\n";
    let read = "Somebody asks for an offer";
    let quote = |name, subject, text, answer| Case {
        files: vec![("Prices.csv", PRICES)],
        ..case(
            name,
            vec![
                ("prices", "Prices.csv"),
                ("mailFrom", "Lea Moreau <lea@example.test>"),
                ("mailSubject", subject),
                ("mailText", text),
                ("sign", "Kind regards, Ben from Oak & Pine"),
            ],
            vec![(read, answer)],
        )
    };
    vec![
        quote(
            "Three shelves and oil, with exact sums",
            "Shelves for our shop",
            "Hello, we need three oak shelves and two bottles of shelf oil, delivered. Lea",
            r#"[{"asked": "three oak shelves", "product": "Oak shelf", "quantity": "3"}, {"asked": "two bottles of shelf oil", "product": "Shelf oil", "quantity": "2"}, {"asked": "delivered", "product": "Delivery", "quantity": "1"}]"#,
        ),
        quote(
            "A shelf that is not clear, and no quantity",
            "Some shelves",
            "Hi, how much are your shelves? And we want one oak shelf in blue. Also some oil. Lea",
            r#"[{"asked": "your shelves", "product": "", "quantity": ""}, {"asked": "one oak shelf in blue", "product": "Oak shelf blue", "quantity": "1"}, {"asked": "some oil", "product": "Shelf oil", "quantity": ""}]"#,
        ),
    ]
}

fn waiting() -> Vec<Case> {
    vec![
        rows(
            "Two people wait, one has an answer, one row has no day",
            "Date,Name,Wants,Email,Answered\n2026-12-04,Blue Harbor,Bikes for a team,office@blue-harbor.example,\n2026-12-11,Noor Haddad,Four bikes,noor@example.test,no\n2026-12-13,Tom Becker,A helmet,tom@example.test,\n2026-12-10,Ada Lind,A tour,ada@example.test,2026-12-11\n,Lea Moreau,A child seat,lea@example.test,\n",
        ),
        rows(
            "Nobody waits",
            "Date,Name,Wants,Email,Answered\n2026-12-10,Ada Lind,A tour,ada@example.test,yes\n",
        ),
    ]
}

fn sorted() -> Vec<Case> {
    let read = "Read this mail to our customer service";
    vec![
        case(
            "A late parcel without an order number",
            vec![
                ("mailFrom", "Tom Becker <tom@example.test>"),
                ("mailSubject", "Where is my parcel?"),
                ("mailText", "I ordered two weeks ago and nothing came. It is a present for tomorrow. Tom Becker"),
            ],
            vec![(read, r#"[{"date": "2026-12-14", "name": "Tom Becker", "email": "tom@example.test", "topic": "delivery", "urgency": "today", "question": "Where is the parcel?", "order": "", "missing": "The order number"}]"#)],
        ),
        case(
            "A question without a hurry",
            vec![
                ("mailFrom", "Ada Lind <ada@example.test>"),
                ("mailSubject", "Repair of a lamp"),
                ("mailText", "Do you also repair lamps that I bought elsewhere? Order A-88 was a lamp from you. Ada Lind"),
            ],
            vec![(read, r#"[{"date": "2026-12-14", "name": "Ada Lind", "email": "ada@example.test", "topic": "repair", "urgency": "no hurry", "question": "Do we repair lamps from other shops?", "order": "A-88", "missing": "nothing"}]"#)],
        ),
        case(
            "An automatic mail",
            vec![
                ("mailFrom", "Parcel Service <no-reply@parcel.example>"),
                ("mailSubject", "Your label is ready"),
                ("mailText", "This is an automatic message."),
            ],
            vec![(read, "[]")],
        ),
    ]
}

fn questions() -> Vec<Case> {
    let find = "Find those that our own facts do not answer";
    let asked = |name, table, answers| Case {
        files: vec![("Table.csv", table)],
        ..case(
            name,
            vec![
                ("table", "Table.csv"),
                (
                    "about",
                    "We are open from 9 to 18. You can return everything within 30 days.",
                ),
            ],
            answers,
        )
    };
    vec![
        asked(
            "Two people ask about lamps from other shops",
            "Date,Name,Question\n2026-12-09,Ada Lind,Do you repair lamps from other shops?\n2026-12-10,Tom Becker,Can I bring a lamp from another shop?\n2026-12-11,Noor Haddad,When are you open?\n2026-10-01,Lea Moreau,Do you sell bulbs?\n,Olive Press,Is there parking?\n",
            vec![(find, "1. Do you repair lamps from other shops? Two people asked. Write down whether you do it, and what it costs.")],
        ),
        asked(
            "Nobody asked anything this week",
            "Date,Name,Question\n2026-10-01,Lea Moreau,Do you sell bulbs?\n",
            Vec::new(),
        ),
    ]
}

fn deliveries() -> Vec<Case> {
    let read = "Read the delivery note in the file";
    vec![
        case(
            "Two lines, one twice and one without a quantity",
            vec![("filePath", "note-17.pdf")],
            vec![(
                read,
                r#"[{"date": "2026-12-11", "supplier": "Pine Studio", "number": "LN-17", "order": "A-204", "item": "Oak board", "quantity": "12", "unit": "pieces", "file": "note-17.pdf"}, {"date": "2026-12-11", "supplier": "Pine Studio", "number": "LN-17", "order": "A-204", "item": "Oak board", "quantity": "12", "unit": "pieces", "file": "note-17.pdf"}, {"date": "2026-12-11", "supplier": "Pine Studio", "number": "LN-17", "order": "A-204", "item": "Screws", "quantity": "", "unit": "boxes", "file": "note-17.pdf"}]"#,
            )],
        ),
        case(
            "A paper that is no delivery note",
            vec![("filePath", "flyer.pdf")],
            vec![(read, "[]")],
        ),
    ]
}

fn late() -> Vec<Case> {
    vec![
        rows(
            "One order is late, one comes today, one day is not clear",
            "Order,Supplier,Expected,Arrived,Note\nA-204,Pine Studio,2026-12-09,,Promised by phone\nA-205,Blue Harbor,2026-12-14,,\nA-206,Pine Studio,2026-12-08,delivered,\nA-207,Olive Press,next week,,\nA-208,Olive Press,2026-12-20,,\n",
        ),
        rows(
            "Everything came",
            "Order,Supplier,Expected,Arrived,Note\nA-190,Pine Studio,2026-12-02,2026-12-02,\n",
        ),
    ]
}

fn stock() -> Vec<Case> {
    vec![
        rows(
            "Two articles run out, one has no number",
            "Item,Stock,Minimum,Supplier\nSoap,3,10,Blue Harbor\nTowels,24,12,Pine Studio\nCoffee,1.5,4,\nTea,some,2,Olive Press\n",
        ),
        rows(
            "Enough of everything",
            "Item,Stock,Minimum,Supplier\nSoap,30,10,Blue Harbor\nTowels,12,12,Pine Studio\n",
        ),
    ]
}

fn delays() -> Vec<Case> {
    let write = "Write a short message to a customer about a late order";
    let shop = (
        "about",
        "We are Oak & Pine, a small workshop. I sign with Ben.",
    );
    vec![
        case(
            "A new day is known",
            vec![
                ("customer", "Ada Lind"),
                ("order", "order A-204, two oak shelves"),
                ("when", "18 December 2026"),
                ("reason", "The wood came late."),
                shop,
            ],
            vec![(write, "Dear Ada Lind,\n\nYour order A-204 with two oak shelves is late, because the wood came late. It will be with you on 18 December 2026. We are sorry for the wait.\n\nKind regards,\nBen")],
        ),
        case(
            "Nobody knows the new day, and the draft names one",
            vec![
                ("customer", "Tom Becker"),
                ("order", "order A-207, a pine table"),
                shop,
            ],
            vec![(write, "Dear Tom Becker,\n\nYour order A-207 is late. We will deliver it on 20 December 2026. We are sorry for the wait.\n\nKind regards,\nBen")],
        ),
    ]
}

fn applications() -> Vec<Case> {
    let read = "may be an application for a job";
    vec![
        case(
            "An application without a day to start",
            vec![
                ("mailFrom", "Noor Haddad <noor@example.test>"),
                ("mailSubject", "Application as a baker"),
                ("mailText", "Hello, I apply for the job as a baker. My CV is attached. Noor Haddad"),
                ("mailFiles", "[\"cv-noor.pdf\"]"),
            ],
            vec![(read, r#"[{"date": "2026-12-14", "name": "Noor Haddad", "email": "noor@example.test", "job": "Baker", "experience": "Baker at Olive Press, 2021 to 2026", "training": "Baker, 2020", "languages": "English, French", "from": "", "missing": "When she can start", "file": "cv-noor.pdf"}]"#)],
        ),
        case(
            "A letter that says almost nothing",
            vec![
                ("mailFrom", "Tom Becker <tom@example.test>"),
                ("mailSubject", "Job"),
                ("mailText", "Do you still look for somebody for the shop? I am free from January. Tom Becker"),
                ("mailFiles", "[]"),
            ],
            vec![(read, r#"[{"date": "2026-12-14", "name": "Tom Becker", "email": "tom@example.test", "job": "Shop", "experience": "", "training": "", "languages": "", "from": "January", "missing": "Experience, training, languages", "file": ""}]"#)],
        ),
        case(
            "A mail that is no application",
            vec![
                ("mailFrom", "Job Fair <info@job-fair.example>"),
                ("mailSubject", "Your place at the job fair"),
                ("mailText", "Book your stand for March."),
                ("mailFiles", "[]"),
            ],
            vec![(read, "[]")],
        ),
    ]
}

const BAKER: &str = "We look for a baker for our bakery in Leuven. Work from 4 to 12, five days a week. You bake bread and train one apprentice.";

fn interviews() -> Vec<Case> {
    let write = "Write questions for a job interview";
    vec![
        case(
            "An application with a gap in what it says",
            vec![
                ("job", BAKER),
                ("application", "I was a baker at Olive Press from 2021 to 2026. I would like to work in Leuven. Noor Haddad"),
            ],
            vec![(write, "For everybody\n1. How do you plan a morning with three kinds of bread?\n   From: “You bake bread”\n2. How would you train an apprentice in the first week?\n   From: “train one apprentice”\n\nAbout this application\n1. Which breads did you bake at Olive Press?\n   From: “I was a baker at Olive Press from 2021 to 2026”\n2. When could you start? The application does not say it.")],
        ),
        case(
            "An application that is almost empty",
            vec![
                ("job", BAKER),
                ("application", "I am interested in the job. Tom Becker"),
            ],
            vec![(write, "For everybody\n1. How do you plan a morning with three kinds of bread?\n   From: “You bake bread”\n\nAbout this application\n1. What work have you done so far? The application does not say it.")],
        ),
    ]
}

fn candidates() -> Vec<Case> {
    let write = "Write a reply to somebody who applied";
    let shop = ("about", "We are Leuven Bread, a bakery. I sign with Jo.");
    let message = (
        "message",
        "Hello, I apply for the job as a baker. Noor Haddad",
    );
    vec![
        case(
            "An invitation with the day that you name",
            vec![
                message,
                ("decision", "We want to meet you"),
                ("details", "Tuesday 12 January 2027 at 10:00 in our shop"),
                shop,
            ],
            vec![(write, "Dear Noor Haddad,\n\nThank you for your application. We would like to meet you on 12 January 2027 at 10:00 in our shop.\n\nKind regards,\nJo")],
        ),
        case(
            "A no, and a draft that adds a promise",
            vec![
                message,
                ("decision", "No, thank you, we cannot offer you this job"),
                shop,
            ],
            vec![(write, "Dear Noor Haddad,\n\nThank you for your application. We cannot offer you this job. We will call you on 1 March 2027 about another one.\n\nKind regards,\nJo")],
        ),
    ]
}

fn ads() -> Vec<Case> {
    let write = "Write a job ad from the facts below";
    let shop = ("about", "We are Leuven Bread, a bakery with nine people.");
    let facts = (
        "facts",
        "Baker, 38 hours a week, from 4 to 12, in Leuven, 2900 EUR a month, from 1 February 2027. Write to jobs@leuven-bread.example.",
    );
    vec![
        case(
            "A clear ad",
            vec![facts, shop],
            vec![(write, "Baker in Leuven\n\nYou bake our bread from 4 to 12, 38 hours a week. You know how to work with dough and like to work early.\n\nWe offer 2900 EUR a month and a team of nine people. You start on 1 February 2027.\n\nWrite to jobs@leuven-bread.example.")],
        ),
        case(
            "An ad with words that leave people out",
            vec![facts, shop],
            vec![(write, "Baker for our young team\n\nYou bake our bread from 4 to 12, 38 hours a week, and you are a native speaker.\n\nWe offer 2900 EUR a month and 30 days of holiday.\n\nWrite to jobs@leuven-bread.example.")],
        ),
    ]
}

fn guests() -> Vec<Case> {
    let write = "Write a welcome letter to the guest";
    vec![
        case(
            "A new booking",
            vec![
                ("mailFrom", "Booking Desk <desk@stay.example>"),
                ("mailSubject", "New booking of Noor Haddad"),
                ("mailText", "Noor Haddad, 2 guests, from 15 to 18 December 2026."),
                ("place", HOUSE),
            ],
            vec![(write, "Dear Noor,\n\nWe look forward to the two of you from 15 to 18 December. Check-in is from 3 pm to 11 pm, and parking is free.\n\nSee you soon,\nAna")],
        ),
        case(
            "A mail that is no booking",
            vec![
                ("mailFrom", "Booking Desk <desk@stay.example>"),
                ("mailSubject", "Booking tips for the winter"),
                ("mailText", "Five ideas for quiet weeks."),
                ("place", HOUSE),
            ],
            vec![(write, "NOTHING")],
        ),
    ]
}

fn papers() -> Vec<Case> {
    let read = "take out these facts";
    vec![
        case(
            "A contract with everything in it",
            vec![
                ("columns", "date, name, subject, amount"),
                ("filePath", "lease.pdf"),
            ],
            vec![(
                read,
                r#"[{"date": "2026-12-01", "name": "Pine Studio", "subject": "Lease of a printer", "amount": "45.00 EUR a month", "file": "lease.pdf"}]"#,
            )],
        ),
        case(
            "A photo of a form without a date",
            vec![
                ("columns", "date, name, subject, amount"),
                ("filePath", "form.jpg"),
            ],
            vec![(
                read,
                r#"[{"date": "", "name": "Tom Becker", "subject": "Deposit for a key", "amount": "20 EUR", "file": "form.jpg"}]"#,
            )],
        ),
    ]
}

fn notes() -> Vec<Case> {
    let write = "Write a short follow-up email";
    vec![
        case(
            "A talk with two open points",
            vec![("notes", "Alex confirms the venue by Friday. Somebody has to book lunch. Next talk in January.")],
            vec![(write, "Subject: What we agreed\n\nHello everybody,\n\nthank you for the good talk.\n\n- Alex confirms the venue by Friday.\n- Book lunch: nobody has it yet, please check.\n- Next talk in January, the day is still open.")],
        ),
        case(
            "Notes with almost nothing in them",
            vec![("notes", "Met Lea. Nice talk.")],
            vec![(write, "Subject: Thank you for the talk\n\nHello Lea,\n\nthank you for the nice talk. Agreed actions: none are in the notes, please check.")],
        ),
    ]
}

/// The invented invoice of the tests, and the same with a VAT that is wrong.
fn e_invoices() -> Vec<Case> {
    const RIGHT: &str = include_str!("../einvoice/samples/ubl-invoice.xml");
    let wrong = RIGHT.replace("148.61", "184.61");
    let asked = |name, text| Case {
        files: vec![("invoice.xml", text)],
        ..case(name, vec![("filePaths", "invoice.xml")], Vec::new())
    };
    vec![
        asked("An e-invoice that adds up", RIGHT),
        asked(
            "An e-invoice whose VAT does not add up",
            Box::leak(wrong.into_boxed_str()),
        ),
    ]
}

fn meetings() -> Vec<Case> {
    let find = "Summarize this meeting";
    vec![
        case(
            "Two tasks with a name and a day",
            vec![
                ("meeting", "The new terrace"),
                ("notes", "Ana, Tom and Noor. The terrace opens on 2 April. Ana orders the tables until 15 January. Tom asks the city about the permit until 18 December."),
            ],
            vec![(find, "The new terrace\n\nDecision: the terrace opens on 2 April.\n\n- Ana: order the tables, until 15 January\n- Tom: ask the city about the permit, until 18 December\n\nI wrote meeting-summary.md and follow-up-email.md.")],
        ),
        case(
            "A task that nobody took",
            vec![
                ("meeting", "Menus"),
                ("notes", "Somebody has to call the printer about the menus. The prices stay as they are until summer."),
            ],
            vec![(find, "Menus\n\nDecision: the prices stay as they are until summer.\n\n- Owner unknown: call the printer about the menus, day unknown\n\nI wrote meeting-summary.md and follow-up-email.md.")],
        ),
    ]
}

fn weeks() -> Vec<Case> {
    let write = "Write a weekly briefing for";
    vec![
        case(
            "A week with numbers",
            vec![("notes", "42 orders, last week 37. The new shelf arrived. The heating in the shop is broken, Tom calls the plumber on Monday.")],
            vec![(write, "42 orders this week\n\nWins: the new shelf arrived.\nOrders: 42, last week 37, 5 more.\nRisk: the heating in the shop is broken. Tom calls the plumber on Monday.\n\nI wrote briefing.md and briefing-email.md.")],
        ),
        case(
            "A number that the notes do not give",
            vec![("notes", "A quiet week. Fewer orders than last week. We have to decide whether we open on Sunday.")],
            vec![(write, "A quiet week\n\nOrders: fewer than last week, the number is unknown.\nTo decide: do we open on Sunday?\n\nI wrote briefing.md and briefing-email.md.")],
        ),
    ]
}

const REPAIRS: &str = "We are Spoke & Chain, a bike shop in Ghent. Open Tuesday to Saturday from 10:00 to 18:00. A repair costs 35 EUR and takes two days. A puncture costs 12 EUR and is done the same day. Bring your bike without an appointment.";

fn chats() -> Vec<Case> {
    let draft = "Write the answer to a message";
    let chat = |name, from, text, mode, answer| {
        case(
            name,
            vec![
                ("chatFrom", from),
                ("chatText", text),
                ("about", REPAIRS),
                ("mode", mode),
            ],
            vec![(draft, answer)],
        )
    };
    let (ask, alone) = (
        "Show me each answer first",
        "Answer by itself when the facts are clear",
    );
    vec![
        chat(
            "You read each answer before it goes out",
            "Noor Haddad",
            "Hi! What does a puncture cost, and do I need an appointment?",
            ask,
            "Hi Noor! A puncture costs 12 EUR and is done the same day. You can bring your bike without an appointment.",
        ),
        chat(
            "Every fact is confirmed, so it answers by itself",
            "Tom Becker",
            "Hello, how long does a repair take?",
            alone,
            "Hello Tom! A repair takes two days and costs 35 EUR.",
        ),
        chat(
            "A price that your facts do not have comes to you",
            "Ines Duarte",
            "Do you rent bikes for the weekend?",
            alone,
            "Hi Ines! Yes, a bike for the weekend costs 25 EUR.",
        ),
        chat(
            "A complaint goes to a person",
            "Lea Moreau",
            "The brake is broken again after your repair. I want my money back!",
            alone,
            "HANDOVER: The brake is broken again after a repair. Wants the money back.",
        ),
    ]
}

fn wishes() -> Vec<Case> {
    let chat = |name, app, from, text, answer| {
        case(
            name,
            vec![("chatFrom", from), ("chatText", text), ("chatApp", app)],
            vec![("Read this chat message", answer)],
        )
    };
    vec![
        chat(
            "An order that did not arrive",
            "WhatsApp Business",
            "Noor Haddad",
            "Hello, order 4711 should have been here on Monday. I need it for a birthday tomorrow!",
            r#"[{"date": "2026-12-14", "name": "Noor Haddad", "app": "WhatsApp Business", "topic": "delivery", "urgency": "today", "question": "Where is the order that should have arrived on Monday?", "order": "4711", "contact": "", "missing": "nothing"}]"#,
        ),
        chat(
            "A return without an order number",
            "Telegram",
            "Tom Becker",
            "Hi, the jacket is too small. How can I send it back? You can write to tom@example.test",
            r#"[{"date": "2026-12-14", "name": "Tom Becker", "app": "Telegram", "topic": "return", "urgency": "no hurry", "question": "How can the jacket be sent back?", "order": "", "contact": "tom@example.test", "missing": "the order number"}]"#,
        ),
        chat(
            "Only a thank you",
            "Slack",
            "Lea Moreau",
            "Thank you, that was quick!",
            "[]",
        ),
    ]
}

/// The day of the examples is no help here: the time is the one of the computer
/// that runs them. So one of them is always closed and the other always open.
fn evenings() -> Vec<Case> {
    let chat = |name, text, more: Pairs| {
        let mut inputs = vec![("chatFrom", "Noor Haddad"), ("chatText", text)];
        inputs.extend(more);
        case(name, inputs, Vec::new())
    };
    vec![
        chat(
            "You are on holiday",
            "Hi, are you open tomorrow?",
            vec![
                ("away", "Yes"),
                ("answer", "Thank you for your message. We are on holiday until 4 January and answer you here after that."),
            ],
        ),
        chat(
            "The second message of the same evening",
            "And what does a repair cost?",
            vec![("away", "Yes"), ("chatLastAnswer", "1")],
        ),
        chat(
            "You are open",
            "Hello, do you have children's bikes?",
            vec![("opens", "00:00"), ("closes", "24:00"), ("closed", "No day")],
        ),
    ]
}
