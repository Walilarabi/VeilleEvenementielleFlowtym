#!/usr/bin/env python3
"""
Génère le modèle Excel FLOWTYM à remplir par l'hôtel :
    public/modeles/FLOWTYM_modele_import_RMS.xlsx

et, avec --filled, une copie remplie de valeurs SYNTHÉTIQUES (aucune donnée réelle), utilisée
par src/domain/flowtymImportModel.test.ts pour prouver que le modèle passe l'import :
    src/domain/fixtures/FLOWTYM_modele_rempli_synthetique.xlsx

Les en-têtes doivent rester identiques à src/domain/ingestion/flowtymModel.ts (le test le vérifie).
Pas de macro, pas de lien externe. Usage :
    python3 scripts/templates/generate_flowtym_import_model.py
    python3 scripts/templates/generate_flowtym_import_model.py --filled
"""
import argparse
import datetime as dt
from pathlib import Path

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = Path(__file__).resolve().parents[2]
MODEL_PATH = ROOT / "public" / "modeles" / "FLOWTYM_modele_import_RMS.xlsx"
FILLED_PATH = ROOT / "src" / "domain" / "fixtures" / "FLOWTYM_modele_rempli_synthetique.xlsx"

ROWS = 500  # lignes préparées (validations, formats) : plus d'un an de dates
DATE_FMT = "dd/mm/yyyy"
MONTH_FMT = "mmmm yyyy"
MONEY_FMT = "#,##0.00"
INT_FMT = "0"

NAVY = "1F3864"
HEADER_FILL = PatternFill("solid", fgColor=NAVY)
HEADER_FONT = Font(bold=True, color="FFFFFF")
REQ_FILL = PatternFill("solid", fgColor="C00000")
EXAMPLE_FILL = PatternFill("solid", fgColor="EDEDED")
EXAMPLE_FONT = Font(italic=True, color="595959")
TITLE_FONT = Font(bold=True, size=16, color=NAVY)
H2_FONT = Font(bold=True, size=12, color=NAVY)
THIN = Side(style="thin", color="BFBFBF")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

DATE_MIN, DATE_MAX = "DATE(2015,1,1)", "DATE(2035,12,31)"

# ---------------------------------------------------------------------------
# Feuilles de données : (en-tête, obligatoire, format, largeur, aide, validation)
# validation : None | ("date",) | ("month",) | ("int", min, max) | ("dec", min, max) | ("list", "a,b") | ("custom", formule, message)
# ---------------------------------------------------------------------------
SHEETS = [
    {
        "name": "Performance journalière",
        "columns": [
            ("Date de séjour", True, DATE_FMT, 14, "La nuit concernée (ex. 12/12/2026). Une seule ligne par date.", ("date",)),
            ("Chambres totales", False, INT_FMT, 12, "Chambres réelles de l'hôtel ce jour-là (45). Jamais les chambres fictives du PMS.", ("int", 0, 1000)),
            ("Hors service", False, INT_FMT, 11, "Chambres bloquées ou en travaux cette nuit. 0 s'il n'y en a aucune, vide si vous ne savez pas.", ("int", 0, 1000)),
            ("Chambres vendues", False, INT_FMT, 12, "Chambres occupées ou réservées cette nuit dans le PMS (Topsys). Sans les réservations que vous avez refusé de saisir dans Topsys.", ("custom", "AND(ISNUMBER({c}),{c}>=0,{c}=INT({c}),OR(ISBLANK(B{r}),{c}<=B{r}-N(C{r})))", "Nombre entier positif, au plus égal aux chambres totales moins les hors service.")),
            ("Chambres restantes", False, INT_FMT, 12, "Facultatif. Chambres encore à vendre (le « Libres » du planning Topsys).", ("int", 0, 1000)),
            ("CA hébergement HT", False, MONEY_FMT, 14, "Chiffre d'affaires chambres de la nuit, HORS TAXES, hors taxe de séjour, hors petit-déjeuner et extras. En euros.", ("dec", 0, 10000000)),
            ("Tarif public affiché", False, MONEY_FMT, 13, "Facultatif. Prix public de la nuit tel qu'affiché au client (TTC), chambre de référence.", ("dec", 0.01, 100000)),
            ("Contrôle", False, None, 22, "Calculé tout seul, à ne pas remplir : totales − hors service − vendues − restantes. « OK » si ça tombe juste. Ignoré à l'import.", None),
        ],
    },
    {
        "name": "Budget",
        "columns": [
            ("Mois", True, MONTH_FMT, 16, "Le 1er du mois : tapez 01/01/2027, Excel affiche « janvier 2027 ».", ("month",)),
            ("Chambres vendues (objectif)", False, INT_FMT, 16, "Nuitées vendues visées sur le mois.", ("int", 0, 1000000)),
            ("Occupation (objectif %)", False, "0.0", 14, "Taux d'occupation visé, de 0 à 100 (ou 85 %).", ("dec", 0, 100)),
            ("ADR HT (objectif)", False, MONEY_FMT, 14, "Prix moyen HT visé (CA hébergement HT / chambres vendues).", ("dec", 0.01, 100000)),
            ("CA hébergement HT (objectif)", False, MONEY_FMT, 16, "Chiffre d'affaires chambres HT visé sur le mois.", ("dec", 0, 100000000)),
        ],
    },
    {
        "name": "Réservations",
        "columns": [
            ("N° de réservation", True, "@", 16, "Numéro de réservation du PMS. Obligatoire.", None),
            ("Ligne / chambre", False, "@", 10, "Pour une réservation de plusieurs chambres sur plusieurs lignes : 1, 2, 3… Sinon vide.", None),
            ("Référence canal (OTA)", False, "@", 18, "Référence Booking, Expedia, D-EDGE… Sert à rapprocher Topsys et D-EDGE.", None),
            ("Statut", True, None, 12, "Confirmée, Option, Annulée, No show ou Partie.", ("list", "Confirmée,Option,Annulée,No show,Partie")),
            ("Date de création", False, DATE_FMT, 13, "Date à laquelle la réservation a été prise.", ("date",)),
            ("Date d'annulation", False, DATE_FMT, 13, "Seulement si le statut est Annulée.", ("date",)),
            ("Arrivée", True, DATE_FMT, 12, "Date d'arrivée. Obligatoire.", ("date",)),
            ("Départ", True, DATE_FMT, 12, "Date de départ (après l'arrivée). Obligatoire.", ("custom", "AND(ISNUMBER({c}),{c}>G{r})", "Le départ doit être une date postérieure à l'arrivée.")),
            ("Chambres", False, INT_FMT, 10, "Nombre de chambres de la ligne (1 par défaut si vide).", ("int", 1, 500)),
            ("Personnes", False, INT_FMT, 10, "Nombre de personnes.", ("int", 1, 2000)),
            ("Type de chambre", False, "@", 16, "Typologie (ex. Double Classique).", None),
            ("Plan tarifaire", False, "@", 16, "Tarif vendu (ex. Flexible, Non remboursable).", None),
            ("Canal", False, "@", 14, "Booking.com, Expedia, Direct, Agoda…", None),
            ("Segment", False, "@", 12, "Loisirs, Affaires, Groupe…", None),
            ("Montant hébergement HT", False, MONEY_FMT, 16, "Montant chambres de toute la ligne, HORS TAXES, hors taxe de séjour et extras.", ("dec", 0, 10000000)),
        ],
    },
    {
        "name": "Tarifs concurrents",
        "columns": [
            ("Date de séjour", True, DATE_FMT, 14, "La nuit observée.", ("date",)),
            ("Concurrent", True, "@", 24, "Nom de l'hôtel concurrent, toujours écrit de la même façon.", None),
            ("Tarif", False, MONEY_FMT, 10, "Prix affiché au client (TTC). Vide si complet ou fermé.", ("dec", 0.01, 100000)),
            ("Disponibilité", False, None, 13, "Disponible, Complet ou Fermé.", ("list", "Disponible,Complet,Fermé")),
            ("Durée de séjour (nuits)", False, INT_FMT, 12, "Durée du séjour cherché (1 en général).", ("int", 1, 60)),
            ("Personnes", False, INT_FMT, 10, "Nombre de personnes cherché (2 en général).", ("int", 1, 20)),
            ("Petit-déjeuner inclus", False, None, 12, "Oui ou Non.", ("list", "Oui,Non")),
            ("Remboursable", False, None, 12, "Oui (annulation gratuite) ou Non.", ("list", "Oui,Non")),
            ("Canal", False, "@", 14, "Où le prix a été vu (Booking.com, site de l'hôtel…).", None),
        ],
    },
    {
        "name": "Demande marché",
        "columns": [
            ("Date de séjour", True, DATE_FMT, 14, "La nuit concernée.", ("date",)),
            ("Indice de demande (0-100)", False, "0", 14, "Indice de demande (par ex. celui de Lighthouse), de 0 à 100.", ("dec", 0, 100)),
            ("Niveau de demande", False, None, 14, "Très faible, Faible, Normale, Élevée ou Très élevée.", ("list", "Très faible,Faible,Normale,Élevée,Très élevée")),
            ("Occupation du marché (%)", False, "0.0", 14, "Occupation estimée du marché, de 0 à 100.", ("dec", 0, 100)),
            ("Commentaire", False, "@", 30, "Libre (salon, grève, événement…).", None),
        ],
    },
]

CONTROL_FORMULA = (
    '=IF(AND(ISNUMBER(B{r}),ISNUMBER(C{r}),ISNUMBER(D{r}),ISNUMBER(E{r})),'
    'IF(B{r}-C{r}-D{r}-E{r}=0,"OK","Écart de "&(B{r}-C{r}-D{r}-E{r})&" chambre(s)"),"")'
)


def add_validation(ws, col_idx, spec, header):
    if spec is None:
        return
    letter = get_column_letter(col_idx)
    rng = f"{letter}2:{letter}{ROWS + 1}"
    kind = spec[0]
    if kind == "date":
        dv = DataValidation(type="date", operator="between", formula1=DATE_MIN, formula2=DATE_MAX, allow_blank=True)
        dv.error = "Tapez une date, par exemple 12/12/2026 (entre 2015 et 2035)."
    elif kind == "month":
        dv = DataValidation(type="custom", formula1=f"AND(ISNUMBER({letter}2),DAY({letter}2)=1)", allow_blank=True)
        dv.error = "Tapez le 1er du mois, par exemple 01/01/2027."
    elif kind == "int":
        dv = DataValidation(type="whole", operator="between", formula1=str(spec[1]), formula2=str(spec[2]), allow_blank=True)
        dv.error = f"Nombre entier entre {spec[1]} et {spec[2]}. Laissez vide si vous ne savez pas (jamais 0 à la place d'une valeur inconnue)."
    elif kind == "dec":
        dv = DataValidation(type="decimal", operator="between", formula1=str(spec[1]), formula2=str(spec[2]), allow_blank=True)
        dv.error = f"Nombre entre {spec[1]} et {spec[2]}. Laissez vide si vous ne savez pas."
    elif kind == "list":
        dv = DataValidation(type="list", formula1=f'"{spec[1]}"', allow_blank=True)
        dv.error = f"Choisissez dans la liste : {spec[1].replace(',', ', ')}."
    elif kind == "custom":
        dv = DataValidation(type="custom", formula1=spec[1].format(c=f"{letter}2", r=2), allow_blank=True)
        dv.error = spec[2]
        # Avertissement (et non blocage) : la saisie reste possible, l'import tranchera.
        dv.errorStyle = "warning"
    dv.errorTitle = header
    dv.showErrorMessage = True
    ws.add_data_validation(dv)
    dv.add(rng)


def build_data_sheet(wb, spec):
    ws = wb.create_sheet(spec["name"])
    for idx, (header, required, fmt, width, help_text, validation) in enumerate(spec["columns"], start=1):
        cell = ws.cell(row=1, column=idx, value=header)
        cell.fill = REQ_FILL if required else HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(wrap_text=True, vertical="center", horizontal="center")
        cell.border = BORDER
        note = ("OBLIGATOIRE. " if required else "") + help_text
        cell.comment = Comment(note, "FLOWTYM", width=320, height=110)
        ws.column_dimensions[get_column_letter(idx)].width = width
        if fmt:
            for r in range(2, ROWS + 2):
                ws.cell(row=r, column=idx).number_format = fmt
        add_validation(ws, idx, validation, header)
        if header == "Contrôle":
            for r in range(2, ROWS + 2):
                c = ws.cell(row=r, column=idx, value=CONTROL_FORMULA.format(r=r))
                c.font = Font(italic=True, color="7F7F7F")
    ws.row_dimensions[1].height = 34
    ws.freeze_panes = "B2"
    ws.auto_filter.ref = None
    return ws


# ---------------------------------------------------------------------------
# Lisez-moi
# ---------------------------------------------------------------------------
README_INTRO = [
    ("title", "FLOWTYM RMS — modèle d'alimentation (version 1)"),
    ("p", "Ce fichier sert à charger vos chiffres dans le RMS sans connexion au PMS. Une feuille = un type de données. Remplissez seulement les feuilles dont vous avez les chiffres ; les feuilles laissées vides sont ignorées."),
    ("h2", "Par quoi commencer"),
    ("p", "1. « Performance journalière » : la plus importante. Une ligne par nuit : chambres totales, hors service, vendues, CA hébergement HT."),
    ("p", "2. « Budget » : vos objectifs mensuels."),
    ("p", "3. « Réservations » : seulement si vous pouvez coller une liste de réservations sortie de Topsys (pas de saisie à la main ligne par ligne)."),
    ("p", "4. « Tarifs concurrents » et « Demande marché » : seulement si vous n'importez pas déjà l'export Lighthouse (qui a son propre import)."),
    ("h2", "Les règles qui comptent"),
    ("p", "• Une case vide veut dire « je ne sais pas ». Ne mettez JAMAIS 0 à la place d'une valeur inconnue : 0 veut dire zéro (0 chambre vendue, 0 € de CA). Le RMS ne remplace jamais une case vide par 0."),
    ("p", "• Montants de l'hôtel (CA, montant des réservations, ADR, budget) : HORS TAXES, hors taxe de séjour, hors petit-déjeuner et extras. Prix public et tarifs concurrents : le prix affiché au client (TTC)."),
    ("p", "• Les chiffres du PMS font foi. Ne saisissez pas les réservations que vous avez refusé d'entrer dans Topsys (réservations « visa » suspectes)."),
    ("p", "• Chambres totales = les chambres réelles (45), jamais les chambres fictives du planning Topsys."),
    ("p", "• Dates : tapez-les normalement (12/12/2026). Une date par ligne, une seule ligne par date. Pas de ligne « Total », pas de cellules fusionnées."),
    ("p", "• Ne renommez pas les en-têtes de la ligne 1. Vous pouvez supprimer une colonne facultative que vous ne remplissez jamais. Les en-têtes rouges sont obligatoires ; passez la souris dessus pour l'aide."),
    ("p", "• Excel vous prévient si une valeur est impossible (date, nombre négatif, vendues supérieures aux chambres disponibles). La colonne « Contrôle » vérifie toute seule totales − hors service − vendues − restantes."),
    ("h2", "La date d'observation (important pour le pickup)"),
    ("p", "Tous les chiffres d'un fichier sont considérés comme vus au même moment. Enregistrez chaque mise à jour sous un NOUVEAU nom avec la date du jour, par exemple FLOWTYM_2026-12-12.xlsx : le RMS propose alors cette date à l'import (vérifiez-la). N'écrasez pas l'ancien fichier : c'est la succession des fichiers qui donne le pickup J-1 / J-7."),
    ("p", "Le carnet de demain soir n'est pas celui d'aujourd'hui : pour les nuits futures, les chambres vendues et le CA sont ceux du carnet au jour de l'observation."),
    ("h2", "Comment charger le fichier"),
    ("p", "RMS → Données & Inventaire → Import de fichiers et saisie manuelle → Importer un fichier. Déposez le fichier, choisissez la feuille, vérifiez la date d'observation, puis Continuer : la feuille est reconnue toute seule (« Modèle FLOWTYM »). Contrôlez l'aperçu (lignes acceptées, avertissements, erreurs) puis Importer."),
    ("p", "Une feuille à la fois : pour la feuille suivante, redéposez le même fichier et choisissez l'autre feuille. Un import se retire depuis « Historique et annulation »."),
]

README_COLUMNS = {
    "Performance journalière": [
        ("Date de séjour", "Obligatoire", "La nuit concernée."),
        ("Chambres totales", "Conseillé", "45, sauf changement de parc. Sans les chambres fictives (FICT) de Topsys."),
        ("Hors service", "Conseillé", "Chambres bloquées (ex. « TRAVAUX » sur le planning Topsys). 0 si aucune."),
        ("Chambres vendues", "Conseillé", "Chambres occupées / réservées dans Topsys. Depuis le planning Topsys : totales − hors service − « Libres » (« Libres » ne compte pas les chambres fictives, et une chambre « TRAVAUX » y compte comme occupée : mettez-la en hors service)."),
        ("Chambres restantes", "Facultatif", "Le « Libres » du planning Topsys."),
        ("CA hébergement HT", "Conseillé", "CA chambres HT de la nuit (carnet pour le futur, réalisé pour le passé). Le planning Topsys (RAP) ne le donne pas : prenez-le dans un état de CA / prévisions de Topsys."),
        ("Tarif public affiché", "Facultatif", "Prix public TTC de la chambre de référence ce jour-là."),
    ],
    "Budget": [
        ("Mois", "Obligatoire", "Le 1er du mois (01/01/2027)."),
        ("Objectifs", "Au moins un", "Chambres vendues, occupation, ADR HT ou CA hébergement HT. Mettez ceux que vous avez."),
    ],
    "Réservations": [
        ("N° de réservation, Statut, Arrivée, Départ", "Obligatoires", "Une ligne par réservation (ou par chambre, avec « Ligne / chambre »)."),
        ("Montant hébergement HT", "Conseillé", "Montant chambres HT de la ligne, pour tout le séjour."),
        ("Aucune donnée personnelle", "—", "Pas de nom, e-mail ni téléphone : le RMS ne les stocke pas et n'en a pas besoin."),
    ],
}

EXAMPLES = {
    "Performance journalière": [
        ["12/12/2026", 45, 2, 38, 5, 4180.00, 149.00, "OK"],
        ["13/12/2026", 45, 0, 31, 14, 3255.50, 139.00, "OK"],
        ["14/12/2026", 45, 0, 27, "", "", "", ""],
    ],
    "Budget": [
        ["janvier 2027", 1050, 75.3, 118.00, 123900.00],
        ["février 2027", 980, "", 112.00, ""],
    ],
    "Réservations": [
        ["R10452", "", "BDC-4471123", "Confirmée", "02/11/2026", "", "12/12/2026", "14/12/2026", 1, 2, "Double Classique", "Flexible", "Booking.com", "Loisirs", 236.36],
        ["R10460", "", "", "Annulée", "05/11/2026", "20/11/2026", "18/12/2026", "25/12/2026", 1, 2, "Double Deluxe", "Flexible", "Agoda", "", 812.00],
    ],
}


def build_readme(wb):
    ws = wb.active
    ws.title = "Lisez-moi"
    ws.column_dimensions["A"].width = 30
    ws.column_dimensions["B"].width = 16
    for col in "CDEFGHIJKLMNO":
        ws.column_dimensions[col].width = 16
    r = 1
    for kind, text in README_INTRO:
        if kind == "h2":
            r += 1
        cell = ws.cell(row=r, column=1, value=text)
        if kind == "title":
            cell.font = TITLE_FONT
            r += 1
        elif kind == "h2":
            cell.font = H2_FONT
        else:
            ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=10)
            cell.alignment = Alignment(wrap_text=True, vertical="top")
            ws.row_dimensions[r].height = 15 * max(1, len(text) // 130 + 1)
        r += 1
    r += 1
    ws.cell(row=r, column=1, value="Quoi mettre dans chaque colonne").font = H2_FONT
    r += 1
    for sheet, rows in README_COLUMNS.items():
        ws.cell(row=r, column=1, value=f"Feuille « {sheet} »").font = Font(bold=True)
        r += 1
        for col, need, text in rows:
            ws.cell(row=r, column=1, value=col)
            ws.cell(row=r, column=2, value=need).font = Font(bold=need.startswith("Obligatoire"))
            c = ws.cell(row=r, column=3, value=text)
            ws.merge_cells(start_row=r, start_column=3, end_row=r, end_column=10)
            c.alignment = Alignment(wrap_text=True, vertical="top")
            ws.row_dimensions[r].height = 15 * max(1, len(text) // 95 + 1)
            r += 1
        r += 1
    ws.cell(row=r, column=1, value="EXEMPLES — à ne pas recopier, ils ne sont jamais importés").font = Font(bold=True, color="C00000", size=12)
    r += 1
    ws.cell(row=r, column=1, value="Ces lignes sont fictives et restent dans cette feuille « Lisez-moi », que le RMS ignore. Les feuilles à remplir sont vides.").font = EXAMPLE_FONT
    r += 2
    by_name = {s["name"]: s for s in SHEETS}
    for sheet, rows in EXAMPLES.items():
        ws.cell(row=r, column=1, value=f"Exemple : feuille « {sheet} »").font = Font(bold=True)
        r += 1
        headers = [c[0] for c in by_name[sheet]["columns"]]
        for i, h in enumerate(headers, start=1):
            c = ws.cell(row=r, column=i, value=h)
            c.font = Font(bold=True, color="595959")
            c.fill = EXAMPLE_FILL
            c.border = BORDER
            c.alignment = Alignment(wrap_text=True)
        r += 1
        for values in rows:
            for i, v in enumerate(values, start=1):
                c = ws.cell(row=r, column=i, value=f"{v}" if isinstance(v, str) else v)
                c.font = EXAMPLE_FONT
                c.fill = EXAMPLE_FILL
                c.border = BORDER
            r += 1
        r += 1
    ws.cell(row=r, column=1, value="Version du modèle : 1. Généré par scripts/templates/generate_flowtym_import_model.py. Aucune macro.").font = Font(size=8, color="7F7F7F")
    ws.sheet_view.showGridLines = False
    # Impression : toute la largeur sur une page.
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.page_setup.orientation = "landscape"


# ---------------------------------------------------------------------------
# Copie remplie (valeurs synthétiques)
# ---------------------------------------------------------------------------
def d(y, m, day):
    return dt.date(y, m, day)


def fill_synthetic(wb):
    """Valeurs inventées, saisies comme le ferait l'hôtel dans Excel (vraies dates Excel)."""
    perf = wb["Performance journalière"]
    start = d(2026, 12, 12)
    for i in range(14):
        r = 2 + i
        night = start + dt.timedelta(days=i)
        ooo = 2 if i < 2 else 0
        sold = [38, 31, 27, 29, 33, 40, 41, 36, 30, 24, 22, 25, 28, 35][i]
        perf.cell(row=r, column=1, value=night)
        perf.cell(row=r, column=2, value=45)
        perf.cell(row=r, column=3, value=ooo)
        perf.cell(row=r, column=4, value=sold)
        if i < 10:
            perf.cell(row=r, column=5, value=45 - ooo - sold)
        if i < 12:
            perf.cell(row=r, column=6, value=round(sold * (105 + i * 1.5), 2))
        if i % 2 == 0:
            perf.cell(row=r, column=7, value=139 + i)
    # Une nuit sans aucune information connue sauf la date : laissée vide, donc non saisie.
    budget = wb["Budget"]
    for i, (month, rooms, occ, adr) in enumerate([(d(2027, 1, 1), 1050, 75.3, 118.0), (d(2027, 2, 1), 980, None, 112.0), (d(2027, 3, 1), None, 82.0, None)]):
        r = 2 + i
        budget.cell(row=r, column=1, value=month)
        if rooms is not None:
            budget.cell(row=r, column=2, value=rooms)
        if occ is not None:
            budget.cell(row=r, column=3, value=occ)
        if adr is not None:
            budget.cell(row=r, column=4, value=adr)
        if rooms is not None and adr is not None:
            budget.cell(row=r, column=5, value=round(rooms * adr, 2))
    resa = wb["Réservations"]
    rows = [
        ["SYNTH-001", None, "BDC-1001", "Confirmée", d(2026, 11, 2), None, d(2026, 12, 12), d(2026, 12, 14), 1, 2, "Double Classique", "Flexible", "Booking.com", "Loisirs", 236.36],
        ["SYNTH-002", "1", None, "Confirmée", d(2026, 11, 20), None, d(2026, 12, 18), d(2026, 12, 21), 1, 2, "Double Deluxe", "Non remboursable", "Direct", "Affaires", 390.0],
        ["SYNTH-002", "2", None, "Confirmée", d(2026, 11, 20), None, d(2026, 12, 18), d(2026, 12, 21), 1, 1, "Double Classique", "Non remboursable", "Direct", "Affaires", 330.0],
        ["SYNTH-003", None, "AGO-2002", "Annulée", d(2026, 11, 5), d(2026, 11, 20), d(2026, 12, 18), d(2026, 12, 25), 1, 2, "Double Deluxe", "Flexible", "Agoda", None, 812.0],
        ["SYNTH-004", None, None, "Option", d(2026, 12, 1), None, d(2027, 1, 8), d(2027, 1, 10), 3, 6, "Triple Classique", "Groupe", "Direct", "Groupe", None],
    ]
    for i, values in enumerate(rows):
        for j, v in enumerate(values, start=1):
            if v is not None:
                resa.cell(row=2 + i, column=j, value=v)
    comp = wb["Tarifs concurrents"]
    rows = [
        [d(2026, 12, 12), "Hôtel Synthétique A", 152.0, "Disponible", 1, 2, "Non", "Oui", "Booking.com"],
        [d(2026, 12, 12), "Hôtel Synthétique B", 171.0, "Disponible", 1, 2, "Non", "Oui", "Booking.com"],
        [d(2026, 12, 12), "Hôtel Synthétique C", None, "Complet", 1, 2, None, None, "Booking.com"],
        [d(2026, 12, 13), "Hôtel Synthétique A", 139.0, "Disponible", 1, 2, "Oui", "Non", "Booking.com"],
    ]
    for i, values in enumerate(rows):
        for j, v in enumerate(values, start=1):
            if v is not None:
                comp.cell(row=2 + i, column=j, value=v)
    dem = wb["Demande marché"]
    rows = [[d(2026, 12, 12), 62, "Élevée", None, "Salon synthétique"], [d(2026, 12, 13), 48, "Normale", 71.5, None], [d(2026, 12, 14), None, "Faible", None, None]]
    for i, values in enumerate(rows):
        for j, v in enumerate(values, start=1):
            if v is not None:
                dem.cell(row=2 + i, column=j, value=v)


def build(filled: bool) -> Path:
    wb = Workbook()
    build_readme(wb)
    for spec in SHEETS:
        build_data_sheet(wb, spec)
    wb.active = 0
    # Pas de valeur en cache pour la colonne « Contrôle » : Excel recalcule à l'ouverture.
    wb.calculation.fullCalcOnLoad = True
    wb.properties.title = "FLOWTYM RMS — modèle d'alimentation v1"
    wb.properties.creator = "FLOWTYM"
    # Dates fixes : un fichier régénéré à l'identique reste identique en contenu.
    wb.properties.created = dt.datetime(2026, 12, 12)
    wb.properties.modified = dt.datetime(2026, 12, 12)
    if filled:
        fill_synthetic(wb)
    path = FILLED_PATH if filled else MODEL_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)
    return path


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--filled", action="store_true", help="copie remplie de valeurs synthétiques (fixture de test)")
    args = parser.parse_args()
    print(build(args.filled))
