"""Sport, category and content rating from a title. Imported by locate.py and build.py.

The rating is an estimate, and errs upward:
  * each sport has a base rating in sports.txt;
  * words in the post title or the video's own title can raise it, never lower it;
  * Reddit's NSFW flag or YouTube's age limit forces TV-MA;
  * TV-G (what kids mode shows) needs a recognised sport. An unrecognised one is at least TV-PG.
Every decision keeps a short reason, shown on the site's info panel.
data/overrides.json can correct single videos by id.
"""
import re
from common import ROOT, norm

CATS = {
    "combat": "Combat & Contact", "medieval": "Blades & Armor", "ball": "Ball, Stick & Goal",
    "skill": "Skill & Precision", "games": "Tabletop & Esports", "strength": "Feats of Strength",
    "race": "Foot Races & Obstacles", "motor": "Motors & Mayhem", "robot": "Robots, RC & Marbles",
    "water": "Water & Boats", "winter": "Snow & Ice", "air": "Flips, Wheels & Air",
    "animal": "Animal Kingdom", "trade": "Work & Trades", "food": "Food & Drink",
    "folk": "Traditional Games", "goof": "Backyard Nonsense", "mixed": "Uncharted Sports",
}
CAT_IDS = list(CATS)
RATINGS = ["TV-G", "TV-PG", "TV-14", "TV-MA"]

RAISE = [
    (3, "adult content", r"topless|nudes?|nudity|naked|porn\w*|onlyfans|sex|sexy|sexual|dicks?|penis|boobs?|tits?|titty|horny|erotic|fetish|gore|decapitat\w*|twerk\w*|orgasm|vibrator|masturbat\w*|cum"),
    (2, "strong language", r"fuck\w*|f ck\w*|shit\w*|bull ?shit|bitch\w*|cunt|asshole|motherf\w*|wtf"),
    (2, "alcohol or drugs", r"beers?|drunk\w*|vodka|tequila|whiske?y|booze|alcohol\w*|drinking|weed|cannabis|cocaine|cig|cigs|cigarettes?|smoking|steroids?|enhanced games"),
    (2, "violence or injury", r"blood\w*|brutal\w*|knock ?outs?|knocked out|\bko\b|kos|injur\w*|dies|died|deadly|killed|kills?|fatal\w*|suicide|broken (leg|bone|arm|neck)|bone fracture|slaughter\w*|stabb\w*|cte|concussion\w*|bare ?knuckle|savage beat\w*|unconscious|execution|war zone|no rules"),
    (2, "weapon used on people or animals", r"tazers?|tasers?|taz(er|e) ball|tak ball|electro ?shock|stun ?guns?|x ?arm|skarping|asian carp"),
    (2, "suggestive", r"testicles?|peepee|bikini\w*|lingerie|strippers?|booty|thong|sexiest|hottest (girl|women)|boyfriend taught"),
    (1, "mild language", r"ass|asses|damn|hell|crap|piss\w*|pee|poop|fart\w*|balls to the wall|badass|deadass|smartass|dumbass|suck(s|ed)?|sperms?"),
    (1, "innuendo or gambling", r"cock(?!horse|erel|er|pit|tail|roach)\w*|pantyhose|balls? (deep|crusher)|betting|gambl\w*|casino|big balls|lions?|tigers?"),
    (1, "adult theme", r"midgets?|dwarf toss\w*|poker|wasted|pints?|snus|pole (danc\w*|sports?)|adult swim|fishcenter|last week tonight|ozzy man"),
    (1, "weapons", r"air ?soft|paint ?ball\w*|guns?|whip sparring|mouse ?traps?"),
    (1, "danger", r"demolition|car jump\w*|fire ?ball|flaming|without (a )?parachute|onbashira|kiotoshi|(?<!red )bulls?|vachettes?|dangerous\w*|crash\w*|extreme fight\w*|insane|wreck\w*|explosion\w*|terrifying|violent|violence|punch\w*|bullets?|stunts?|dont try|do not try"),
]
RAISE = [(r, why, re.compile(rf"\b(?:{rx})\b")) for r, why, rx in RAISE]
OFFTOPIC = re.compile(r"promo ?code|1xbet|betting (site|tips)|aviator predictor|whatsapp|onlyfans|telegram|crypto|"
                      r"\bgaza\b|\btrump\b|swastika|earn money|\bcasino\b|subscribe to my|license plates|discount code|"
                      r"church will take place|tournament with \d+ competitors")


def read_sports():
    out = []
    for n, line in enumerate((ROOT / "pipeline/sports.txt").read_text().splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        # the pattern may contain "|", so take fixed fields from both ends
        name, cat, rating, rest = [x.strip() for x in line.split("|", 3)]
        rx, _, query = rest.rpartition(" | ")
        if not rx:                                  # no query column
            rx, query = rest, ""
        assert cat in CATS, f"sports.txt:{n}: unknown category {cat}"
        out.append({"name": name, "cat": cat, "rating": int(rating), "rx": re.compile(rf"\b(?:{rx.strip()})"), "query": query.strip()})
    out.append({"name": "Uncharted Sport", "cat": "mixed", "rating": 1, "rx": re.compile(r"(?!)"), "query": "-"})
    return out


SPORTS = read_sports()
UNKNOWN = len(SPORTS) - 1


def sport_of(*titles):
    """Index into SPORTS. Earlier titles are trusted first (the poster's, then the video's own)."""
    for t in titles:
        t = norm(t)
        for i, s in enumerate(SPORTS):
            if t and s["rx"].search(t):
                return i
    return UNKNOWN


def rate(sport, titles, nsfw=False, age=0):
    """(rating 0-3, reason)."""
    s = SPORTS[sport]
    level, why = s["rating"], "usual for this sport"
    if sport == UNKNOWN:
        why = "sport not recognised"
    text = " | ".join(norm(t) for t in titles)
    for r, reason, rx in RAISE:
        if r > level and rx.search(text):
            level, why = r, f"{reason} in the title"
    if level == 0 and not any(re.search(r"\w{3}", t) for t in titles):
        level, why = 1, "the title says nothing"
    if nsfw or age >= 18:
        level, why = 3, "marked adult by the source site"
    return level, why


def offtopic(title):
    return bool(OFFTOPIC.search(norm(title)))
