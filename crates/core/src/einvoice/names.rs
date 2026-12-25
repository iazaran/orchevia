//! The names of columns in French, Dutch, German and Spanish, as people write
//! them above the table of an order or of a new invoice.

/// The English name that `compare.rs` and `make.rs` know, and the same in the
/// other languages, without accents, spaces and signs. A word with more than one
/// meaning, such as the French “Référence”, is not here: nobody guesses it.
const NAMES: &[(&str, &str)] = &[
    ("order", "commande bestelling bestellung auftrag pedido"),
    ("ordernumber", "numerodecommande numerocommande ndecommande ncommande bestelnummer bestellingsnummer bestelnr ordernummer bestellnummer bestellnr auftragsnummer auftragsnr numerodepedido numeropedido nodepedido npedido ndepedido"),
    ("invoice", "facture factuur rechnung factura"),
    ("invoicenumber", "numerodefacture numerofacture ndefacture nfacture factuurnummer factuurnr rechnungsnummer rechnungsnr numerodefactura numerofactura nodefactura ndefactura nfactura"),
    ("creditnote", "avoir notedecredit creditnota gutschrift rechnungskorrektur notadecredito abono facturarectificativa"),
    ("number", "numero nummer"),
    ("date", "datum fecha"),
    ("invoicedate", "datedefacture datefacture datedelafacture factuurdatum rechnungsdatum fechadefactura fechafactura"),
    ("due", "echeance fallig faellig falligam faelligam vencimiento"),
    ("duedate", "datedecheance dateecheance vervaldatum uiterstebetaaldatum falligkeitsdatum faelligkeitsdatum zahlungsziel fechadevencimiento fechavencimiento"),
    ("deliverydate", "datedelivraison leverdatum leveringsdatum lieferdatum leistungsdatum fechadeentrega fechaentrega"),
    ("currency", "devise monnaie munt munteenheid valuta wahrung waehrung moneda divisa"),
    ("supplier", "fournisseur leverancier lieferant proveedor"),
    ("suppliername", "nomdufournisseur nomfournisseur naamleverancier leveranciersnaam lieferantenname nombredelproveedor nombreproveedor"),
    ("vendor", "vendeur verkoper verkaufer verkaeufer vendedor"),
    ("customer", "klant kunde cliente"),
    ("customername", "nomduclient nomclient klantnaam naamklant kundenname nombredelcliente nombrecliente"),
    ("customerreference", "klantreferentie uwreferentie kundenreferenz ihrzeichen ihrereferenz referenceclient votrereference referenciadelcliente sureferencia"),
    ("company", "entreprise societe bedrijf firma unternehmen empresa"),
    ("name", "nom naam nombre"),
    ("address", "adresse adres anschrift direccion"),
    ("street", "rue straat strasse calle"),
    ("postcode", "codepostal plz postleitzahl codigopostal"),
    ("city", "ville plaats stad woonplaats ort stadt ciudad localidad"),
    ("country", "pays land pais"),
    ("phone", "telefoon telefon telefono"),
    ("emailaddress", "courriel adressemail emailadres emailadresse correo correoelectronico"),
    ("vatnumber", "numerodetva numerotva ndetva ntva btwnummer btwnr ustidnr ustid umsatzsteuerid mwstnummer mwstnr numerodeiva numeroiva"),
    ("account", "compte comptebancaire rekening rekeningnummer bankrekening bankrekeningnummer konto kontonummer bankkonto bankverbindung cuenta cuentabancaria numerodecuenta"),
    // On a line, these are the rate. An amount is a value of its own.
    ("vat", "tva btw mwst ust umsatzsteuer mehrwertsteuer iva"),
    ("vatamount", "montanttva montantdetva montantdelatva btwbedrag mwstbetrag ustbetrag umsatzsteuerbetrag mehrwertsteuerbetrag steuerbetrag importeiva importedeiva importedeliva cuotaiva cuotadeiva"),
    ("vattotal", "totaltva totaldelatva totaalbtw btwtotaal mwstgesamt gesamtmwst totaliva ivatotal"),
    ("vatrate", "tauxtva tauxdetva btwtarief btwpercentage mwstsatz ustsatz steuersatz tipodeiva tipoiva"),
    ("net", "ht montantht totalht horstva netto nettobedrag nettobetrag exclbtw totaalexclbtw bedragexclbtw neto importeneto baseimponible siniva totalsiniva"),
    ("gross", "ttc montantttc totalttc bruto brutobedrag inclbtw totaalinclbtw bedraginclbtw brutto bruttobetrag coniva totalconiva"),
    ("amount", "montant bedrag betrag importe"),
    ("total", "totaal gesamt summe"),
    ("totalamount", "montanttotal totaalbedrag gesamtbetrag gesamtsumme importetotal"),
    ("topay", "apayer netapayer montantapayer resteapayer tebetalen zuzahlen zahlbetrag apagar totalapagar"),
    ("alreadypaid", "paye dejapaye betaald reedsbetaald bezahlt bereitsbezahlt pagado yapagado"),
    ("prepayment", "acompte voorschot anzahlung anticipo"),
    ("discount", "remise rabais korting rabatt nachlass descuento"),
    ("shipping", "port fraisdeport fraisdelivraison verzending verzendkosten versand versandkosten gastosdeenvio envio"),
    ("note", "remarque opmerking bemerkung notiz anmerkung nota observaciones"),
    ("lines", "lignes regels zeilen positionen posten lineas"),
    ("items", "articles artikelen articulos"),
    ("products", "produits producten produkte productos"),
    ("article", "artikel articulo"),
    ("articlenumber", "numerodarticle codearticle referencearticle artikelnummer artikelnr artikelcode numerodearticulo codigodearticulo"),
    ("product", "produit produkt producto"),
    ("productname", "nomduproduit productnaam produktname nombredelproducto"),
    ("productcode", "codeproduit produktcode codigodeproducto"),
    ("service", "prestation dienst dienstleistung leistung servicio"),
    ("description", "designation libelle omschrijving beschrijving beschreibung bezeichnung descripcion concepto"),
    ("quantity", "quantite qte aantal hoeveelheid menge anzahl cantidad"),
    ("unit", "unite eenheid einheit unidad"),
    ("price", "prix prijs preis precio"),
    ("unitprice", "prixunitaire prixunitaireht puht prixalunite eenheidsprijs stukprijs prijsperstuk prijspereenheid einzelpreis stuckpreis stueckpreis preisproeinheit preisprostuck preciounitario precioporunidad"),
];

/// Who a name is about, in front of it: `Klant land`, `Kunden-USt-IdNr.`
const IN_FRONT: &[(&str, &str)] = &[
    ("customer", "klanten klant kunden kunde cliente client"),
    (
        "supplier",
        "leveranciers leverancier lieferanten lieferant fournisseur proveedor",
    ),
];
/// The same behind it: `Pays du client`.
const BEHIND: &[(&str, &str)] = &[
    ("customer", "duclient client delcliente cliente"),
    (
        "supplier",
        "dufournisseur fournisseur delproveedor proveedor",
    ),
];

/// Units as people write them, beside the English ones in `make.rs`.
const UNITS: &[(&str, &str)] = &[
    ("piece", "stuk stuks stuck stueck stk piezas pieza pza"),
    (
        "hour",
        "heure heures uur uren stunde stunden std hora horas",
    ),
    ("day", "jour jours dag dagen tag tage dia dias"),
    ("week", "semaine semaines weken woche wochen semana semanas"),
    ("month", "mois maand maanden monat monate mes meses"),
    ("year", "an ans jaar jaren jahr jahre ano anos"),
    ("minute", "minuten minuut minuto minutos"),
    (
        "kilogram",
        "kilo kilos kilogramme kilogrammes kilogramm kilogramo kilogramos",
    ),
    ("gram", "gramme grammes gramm gramo gramos"),
    ("ton", "tonnes tonnen tonelada toneladas"),
    ("metre", "metres meters metro metros"),
    ("litre", "litres liters litro litros"),
    ("lump sum", "forfait pauschal pauschale"),
];

/// Letters without their accents.
fn folded(text: &str) -> String {
    let apart = icu_normalizer::DecomposingNormalizerBorrowed::new_nfd().normalize(text);
    let mut found = String::new();
    for c in apart.to_lowercase().chars() {
        match c {
            '\u{300}'..='\u{36f}' => {}
            'ß' => found.push_str("ss"),
            // `N.º`
            'º' => found.push('o'),
            c => found.push(c),
        }
    }
    found
}

fn same_in(table: &[(&'static str, &str)], word: &str) -> Option<&'static str> {
    let word = folded(word);
    let is_it = |words: &str| words.split(' ').any(|one| one == word);
    let found = table.iter().find(|(_, words)| is_it(words));
    found.map(|(english, _)| *english)
}

/// `customercountry` for the country of the customer.
fn of_somebody(key: &str) -> Option<String> {
    let key = folded(key);
    let part = |table: &[(&'static str, &str)], cut: &dyn Fn(&str) -> Option<String>| {
        table.iter().find_map(|(who, words)| {
            let rest = words.split(' ').find_map(cut)?;
            let what = match rest.as_str() {
                "peppol" | "iban" | "email" => rest.as_str(),
                rest => same_in(NAMES, rest)?,
            };
            Some(format!("{who}{what}"))
        })
    };
    part(IN_FRONT, &|who| key.strip_prefix(who).map(str::to_string))
        .or_else(|| part(BEHIND, &|who| key.strip_suffix(who).map(str::to_string)))
}

/// `pricecurrency` for `Prijs valuta` and `Devise du prix`.
fn currency_of(key: &str) -> Option<String> {
    let key = folded(key);
    let (_, words) = NAMES.iter().find(|(english, _)| *english == "currency")?;
    words.split(' ').find_map(|word| {
        let behind = key.strip_prefix(word).map(|of| {
            let small = ["dela", "del", "du", "de"];
            small
                .iter()
                .find_map(|word| of.strip_prefix(word))
                .unwrap_or(of)
        });
        let of = [key.strip_suffix(word), behind];
        let of = of.into_iter().flatten().find_map(|of| same_in(NAMES, of));
        of.map(|of| format!("{of}currency"))
    })
}

/// The English name of a column, from its `column_key`. Other names stay.
pub(super) fn english(key: String) -> String {
    let known = same_in(NAMES, &key).map(str::to_string);
    let known = known.or_else(|| of_somebody(&key));
    known.or_else(|| currency_of(&key)).unwrap_or(key)
}

/// The English word for a unit. `STK` in capitals is a code of the official list
/// (a stick), and `Stk` is how German orders write a piece.
pub(super) fn unit(word: &str) -> &str {
    let word = word.trim();
    if word == word.to_uppercase() && super::codes::known(super::codes::UNITS, word) {
        return word;
    }
    same_in(UNITS, word.trim_end_matches('.')).unwrap_or(word)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_name_is_there_once_and_as_it_is_looked_up() {
        for table in [NAMES, UNITS] {
            let mut seen = HashSet::new();
            for (english, words) in table {
                for word in words.split(' ') {
                    assert_eq!(folded(&crate::data::column_key(word)), word);
                    assert!(seen.insert(word), "{word} is there twice");
                    assert_ne!(word, *english);
                }
            }
            let known: HashSet<&str> = table.iter().map(|(english, _)| *english).collect();
            assert!(seen.is_disjoint(&known));
        }
    }

    #[test]
    fn names_are_found_as_people_write_them() {
        for (written, name) in [
            ("Fälligkeitsdatum", "duedate"),
            ("Faelligkeitsdatum", "duedate"),
            ("Prix unitaire (HT)", "unitprice"),
            ("N° de commande", "ordernumber"),
            ("N.º de factura", "invoicenumber"),
            ("Quantité", "quantity"),
            ("Straße", "street"),
            ("Montant TTC", "gross"),
            ("BTW %", "vat"),
            ("Montant TVA", "vatamount"),
            ("BTW-bedrag", "vatamount"),
            ("MwSt-Betrag", "vatamount"),
            ("BTW valuta", "vatcurrency"),
            ("Devise de la TVA", "vatcurrency"),
            ("MwSt-Währung", "vatcurrency"),
            ("Moneda del IVA", "vatcurrency"),
            ("Prijs valuta", "pricecurrency"),
            ("Munteenheid", "currency"),
            ("Importe IVA", "vatamount"),
            ("Klant land", "customercountry"),
            ("Kunden-USt-IdNr.", "customervatnumber"),
            ("Pays du client", "customercountry"),
            ("IVA del cliente", "customervat"),
            ("Klant Peppol", "customerpeppol"),
            // English, also when it begins like another language.
            ("Client", "client"),
            ("Client number", "clientnumber"),
            // Not clear, so it stays an unknown name.
            ("Référence", "référence"),
            ("Quantity", "quantity"),
        ] {
            assert_eq!(english(crate::data::column_key(written)), name, "{written}");
        }
        assert_eq!(unit("Stück"), "piece");
        assert_eq!(unit("Stk"), "piece");
        assert_eq!(unit("STK"), "STK");
        assert_eq!(unit("Std."), "hour");
        assert_eq!(unit("pcs"), "pcs");
    }
}
