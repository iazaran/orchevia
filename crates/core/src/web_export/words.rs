//! What Orchevia never presses on a website. It reads: anything that could
//! buy, send, change or delete something stays untouched, also when a person
//! presses it while showing.

use super::{shown, Thing};

/// Whole words that change something, in the languages of many websites.
/// Written without accents and in small letters.
const CHANGES: &[&str] = &[
    // English
    "accept",
    "approve",
    "buy",
    "cancel",
    "checkout",
    "confirm",
    "deactivate",
    "decline",
    "delete",
    "deny",
    "disable",
    "discard",
    "donate",
    "erase",
    "logoff",
    "logout",
    "overwrite",
    "pay",
    "publish",
    "purchase",
    "refund",
    "reject",
    "remove",
    "rename",
    "revoke",
    "save",
    "send",
    "signout",
    "submit",
    "subscribe",
    "terminate",
    "transfer",
    "trash",
    "unsubscribe",
    "upload",
    "withdraw",
    // German
    "abbestellen",
    "abbrechen",
    "ablehnen",
    "abmelden",
    "absenden",
    "abschicken",
    "akzeptieren",
    "bestatigen",
    "bestellen",
    "bezahlen",
    "buchen",
    "entfernen",
    "genehmigen",
    "hochladen",
    "kaufen",
    "kundigen",
    "loschen",
    "senden",
    "speichern",
    "stornieren",
    "uberweisen",
    "veroffentlichen",
    "verwerfen",
    "zahlen",
    "zahlungspflichtig",
    // French
    "accepter",
    "acheter",
    "annuler",
    "approuver",
    "commander",
    "confirmer",
    "deconnecter",
    "deconnexion",
    "effacer",
    "enregistrer",
    "envoyer",
    "payer",
    "publier",
    "refuser",
    "rembourser",
    "resilier",
    "retirer",
    "supprimer",
    "televerser",
    "valider",
    // Spanish
    "aceptar",
    "anular",
    "aprobar",
    "borrar",
    "cancelar",
    "comprar",
    "confirmar",
    "eliminar",
    "enviar",
    "guardar",
    "pagar",
    "publicar",
    "quitar",
    "rechazar",
    "transferir",
    // Dutch
    "accepteren",
    "afrekenen",
    "afwijzen",
    "annuleren",
    "bestellen",
    "betalen",
    "bevestigen",
    "goedkeuren",
    "kopen",
    "opslaan",
    "opzeggen",
    "overmaken",
    "uitloggen",
    "versturen",
    "verwijderen",
    "verzenden",
    "wissen",
    // Italian and Portuguese
    "acquista",
    "annulla",
    "apagar",
    "cancella",
    "compra",
    "conferma",
    "elimina",
    "excluir",
    "guardar",
    "invia",
    "ordina",
    "paga",
    "remover",
    "rimuovi",
    "salva",
    "salvar",
    // Polish
    "anuluj",
    "kup",
    "potwierdz",
    "usun",
    "wyslij",
    "zamow",
    "zapisz",
    "zaplac",
];

/// Words that only change something at the start: `Order now`, but not
/// `Order history` or the column `Order`.
const FIRST: &[(&str, &[&str])] = &[
    ("order", &["", "again", "all", "it", "now", "these", "this"]),
    ("book", &["", "it", "now", "this"]),
    ("reserve", &["", "it", "now", "this"]),
    ("post", &["", "it", "now", "this"]),
    ("place", &["order", "your", "the", "an", "bid"]),
    ("check", &["out"]),
    ("log", &["off", "out"]),
    ("sign", &["off", "out"]),
    ("se", &["deconnecter"]),
    ("cerrar", &["sesion"]),
    ("realizar", &["pedido"]),
    ("passer", &["commande", "la"]),
    ("plaats", &["bestelling"]),
];

/// Small letters without the accents that these languages use.
fn plain(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ą' => 'a',
            'ç' | 'ć' => 'c',
            'è' | 'é' | 'ê' | 'ë' | 'ę' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ł' => 'l',
            'ñ' | 'ń' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ś' => 's',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ź' | 'ż' => 'z',
            other => other,
        })
        // An accent that stands alone, as some systems write it.
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect()
}

fn words(text: &str) -> Vec<String> {
    plain(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect()
}

fn sounds_like_a_change(text: &str) -> bool {
    let words = words(text);
    let second = words.get(1).map_or("", String::as_str);
    words.iter().any(|word| CHANGES.contains(&word.as_str()))
        || FIRST.iter().any(|(first, then)| {
            words.first().is_some_and(|word| word == first) && then.contains(&second)
        })
}

/// The parts of a path that name what it does: `/orders/7/delete`.
fn path_changes(address: &str) -> bool {
    let Some((_, path)) = address
        .split_once("://")
        .and_then(|(_, r)| r.split_once('/'))
    else {
        return false;
    };
    let path = path.split(['?', '#']).next().unwrap_or("");
    path.split('/')
        .any(|part| CHANGES.contains(&plain(part).as_str()))
}

pub const NO_FILES: &str = "Orchevia never uploads files to a website.";

/// Why this thing is not pressed. `None`: it only leads somewhere.
pub fn refusal(thing: &Thing) -> Option<String> {
    let name = shown(&thing.target.name);
    let nothing = "Orchevia only reads websites, so it was not pressed.";
    if thing.secret {
        return Some(
            "This belongs to signing in or paying. Orchevia never keeps or repeats that.".into(),
        );
    }
    if thing.file {
        return Some(NO_FILES.into());
    }
    if thing.download {
        return Some(format!(
            "{name} would download a file. {nothing} Go to the list on the page instead."
        ));
    }
    if thing.sends == "post" {
        return Some(format!("{name} sends a form to the website. {nothing}"));
    }
    let says = [&thing.target.name, &thing.says];
    if says.iter().any(|text| sounds_like_a_change(text)) || path_changes(&thing.href) {
        return Some(format!(
            "{name} sounds as if it changes something. {nothing}"
        ));
    }
    let link = thing.href.trim().to_ascii_lowercase();
    let leads = ["http://", "https://", "javascript:"];
    if !link.is_empty() && !leads.iter().any(|start| link.starts_with(start)) {
        return Some(format!("{name} opens another program. {nothing}"));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web_export::Target;

    fn named(name: &str) -> Thing {
        Thing {
            target: Target {
                tag: "button".into(),
                name: name.into(),
                ..Target::default()
            },
            ..Thing::default()
        }
    }

    #[test]
    fn words_that_change_something_are_refused_in_many_languages() {
        for name in [
            "Delete",
            "Delete order",
            "Pay now",
            "Buy",
            "Send reminder",
            "Order",
            "Order now",
            "Place order",
            "Confirm",
            "Remove",
            "Cancel",
            "Cancel order",
            "Check out",
            "Log out",
            "Sign out",
            "SUBMIT",
            "Yes, delete it",
            "Save",
            "Löschen",
            "Lo\u{308}schen",
            "Zahlungspflichtig bestellen",
            "Jetzt kaufen",
            "Bestätigen",
            "Rechnung stornieren",
            "Kündigen",
            "Supprimer",
            "Annuler la commande",
            "Passer commande",
            "Résilier",
            "Se déconnecter",
            "Eliminar",
            "Cancelar pedido",
            "Enviar",
            "Cerrar sesión",
            "Realizar pedido",
            "Verwijderen",
            "Betalen",
            "Bestelling annuleren",
            "Plaats bestelling",
            "Elimina",
            "Usuń",
        ] {
            assert!(refusal(&named(name)).is_some(), "{name}");
        }
    }

    #[test]
    fn words_that_only_lead_somewhere_are_fine() {
        for name in [
            "Orders",
            "Order history",
            "Order 1001",
            "My orders",
            "Paid",
            "Payments",
            "Sent",
            "Cancelled",
            "Deleted items",
            "Next",
            "Weiter",
            "Suivant",
            "Siguiente",
            "Volgende",
            "Bestellungen",
            "Commandes",
            "Pedidos",
            "Facturen",
            "Apply filter",
            "Search",
            "Show all",
            "Posts",
            "Bookings",
            "Signed contracts",
            "Log",
            "Checks",
            "",
            "2",
            "›",
        ] {
            assert_eq!(refusal(&named(name)), None, "{name}");
        }
    }

    #[test]
    fn forms_files_secrets_and_other_programs_are_refused() {
        let thing = |change: fn(&mut Thing)| {
            let mut thing = named("Go on");
            change(&mut thing);
            refusal(&thing).unwrap_or_default()
        };
        assert!(thing(|t| t.sends = "post".into()).contains("sends a form"));
        // A bin without a name of its own.
        assert!(thing(|t| t.says = "Delete".into()).contains("changes something"));
        assert!(thing(|t| t.file = true).contains("uploads"));
        assert!(thing(|t| t.download = true).contains("download"));
        assert!(thing(|t| t.secret = true).contains("signing in"));
        assert!(thing(|t| t.href = "mailto:a@example.com".into()).contains("another program"));
        assert!(
            thing(|t| t.href = "https://a.example/orders/7/delete?x=1".into())
                .contains("changes something")
        );
        for fine in [
            "",
            "https://a.example/deleted-items",
            "https://a.example/orders?sort=send",
            "javascript:void(0)",
        ] {
            let mut link = named("Go on");
            link.href = fine.into();
            link.sends = "get".into();
            assert_eq!(refusal(&link), None, "{fine}");
        }
    }
}
