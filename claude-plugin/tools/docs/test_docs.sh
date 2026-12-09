#!/usr/bin/env bash
# Self-test for tools/docs (check_customer_guide.py, check_guide_parity.py). Temp folders only; exits non-zero on any failure.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PY="$(command -v python3 || command -v python)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FAIL=0
ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }
check() { if printf '%s' "$2" | grep -qE -- "$3"; then ok "$1"; else bad "$1 :: ${2:0:400}"; fi; }
run() { "$PY" "$HERE/check_customer_guide.py" "$@" 2>&1; echo "exit=$?"; }

mkdir -p "$T/app/src" "$T/guides/customer/it-IT" "$T/guides/customer/en-US"
printf '{"idRanges":[{"from":70000000,"to":70000049}]}' > "$T/app/app.json"
printf 'codeunit 70000007 "DSC XYZ Export Engine"\n{\n}\n' > "$T/app/src/a.al"
G="$T/guides/customer"; A="$T/app/app.json"

# 1. clean guide
printf '# App\n\nInvia i documenti da Business Central.\n\n1. Apri **Cerca (Alt+Q)**.\n' > "$G/it-IT/index.md"
printf '# App\n\nSend documents from Business Central. Up to 500 documents.\n' > "$G/en-US/index.md"
out="$(run "$G" --app-json "$A")"
check "clean guide passes" "$out" '2 pages, 0 errors, 0 warnings'
check "clean guide exit 0" "$out" 'exit=0'

# 2. every leak is caught
cat > "$G/it-IT/setup.md" <<'EOF'
# Setup
In questa versione il campo non ha effetto.
Crea la voce con ID 70000007.
Il valore va ancora da confermare con il cliente.
## Diagnostica
> **Riferimenti tecnici:** vedi il log
Vedi [la guida interna](../../functional/it-IT/setup.md).
La codeunit elabora la coda.
Gestito da DSC XYZ Export Engine.
Controlla il payload della chiamata.
La funzione non è ancora disponibile.
3. Scegli **Invia**.
   <!-- capture: recording=a.yml after=3 pins="Invia" reviewed=false -->
EOF
out="$(run "$G" --app-json "$A")"
for rule in version-limit object-id unconfirmed internal-section technical-box internal-link al-keyword object-name support-internals; do
  check "catches $rule" "$out" "error +it-IT/setup.md:[0-9]+ +$rule"
done
check "not-yet is a warning" "$out" 'warning it-IT/setup.md:[0-9]+ +not-yet'
check "unreviewed screenshot is a warning" "$out" 'warning it-IT/setup.md:[0-9]+ +unreviewed-screenshot'
check "leaks exit 1" "$out" 'exit=1'
check "marker text is not scanned" "$(printf '%s' "$out" | grep -c 'a.yml')" '^0$'
out="$(run "$G" --app-json "$A" --release)"
check "--release makes unreviewed an error" "$out" 'error +it-IT/setup.md:[0-9]+ +unreviewed-screenshot'

# 2b. a value that looks like a secret is an error, a masked one is not
HEXKEY="$(printf "0123456789abcdef%.0s" 1 2)"
printf '# K\nIncolla `%s` nel campo.\n' "$HEXKEY" > "$G/it-IT/setup.md"
out="$(run "$G" --app-json "$A")"
check "catches a key-like value" "$out" 'error +it-IT/setup.md:2 +secret-like-value'
printf '# K\nLa chiave ha la forma `PROD-xxxxxxxxxxxxxxxxxxxxxxxxxxxx`. Vedi getting-started-with-the-app.md e 20261207123456.\n' > "$G/it-IT/setup.md"
out="$(run "$G" --app-json "$A")"
check "masked value and plain words pass" "$out" '0 errors'

# 3. a number outside the ID range is fine
printf '# N\nFino a 69999999 righe e 12345 documenti.\n' > "$G/it-IT/setup.md"
out="$(run "$G" --app-json "$A")"
check "number outside range passes" "$out" '0 errors'

# 4. allow and forbid
printf '# F\nAmbiente TestSetup2. La codeunit qui e'"'"' una caption.\n' > "$G/it-IT/setup.md"
printf '{"allow":[{"file":"it-IT/setup.md","text":"codeunit","reason":"caption"}],"forbid":["TestSetup2"]}' > "$G/.guidecheck.json"
out="$(run "$G" --app-json "$A")"
check "forbid adds a word" "$out" 'forbidden-word: TestSetup2'
check "allow suppresses a finding" "$(printf '%s' "$out" | grep -c 'al-keyword')" '^0$'

# 5. json output and bad folder
out="$(run "$G" --app-json "$A" --json)"
check "json output" "$out" '"errors": 1'
out="$(run "$T/missing")"
check "missing folder exit 2" "$out" 'exit=2'

# ---------------------------------------------------------------- check_guide_parity.py
par() { "$PY" "$HERE/check_guide_parity.py" "$@" 2>&1; echo "exit=$?"; }
P="$T/par/functional"; mkdir -p "$P/it-IT/articles" "$P/en-US/articles" "$P/en-US/_site" "$P/en-US/reference"
page_it() { cat <<'EOF'
# Titolo
## Come funziona
```mermaid
flowchart TD
    A["Uno"] --> B{"Idoneo?"}
    B -- Sì --> C["Due"]
```
## Tutorial: come fare
1. Apri **Cerca**.
   <!-- capture: recording=a.yml after=3 pins="Cerca" reviewed=false -->
2. Scegli **OK**.
| Campo | Descrizione |
|---|---|
| **A** | b |
EOF
}
page_it > "$P/it-IT/a.md"
page_it | sed 's/Titolo/Title/; s/Uno/One/; s/Idoneo/Eligible/; s/Sì/Yes/; s/Due/Two/; s/pins="Cerca"/pins="Search"/; s/Apri \*\*Cerca/Open **Search/' > "$P/en-US/a.md"
printf -- '- name: A
  href: a.md
' > "$P/it-IT/toc.yml"; cp "$P/it-IT/toc.yml" "$P/en-US/toc.yml"
echo '# generated' > "$P/en-US/_site/x.md"; echo '# generated' > "$P/en-US/reference/y.md"
out="$(par "$P")"
check "parity: translated page passes" "$out" '2 files in it-IT, 2 in en-US, 0 differences'
check "parity: exit 0" "$out" 'exit=0'
echo '# Solo italiano' > "$P/it-IT/articles/b.md"
out="$(par "$P")"
check "parity: missing page" "$out" 'diff +articles/b.md +missing in en-US'
rm "$P/it-IT/articles/b.md"
sed -i 's/^2\. Scegli.*$//' "$P/en-US/a.md"
out="$(par "$P")"
check "parity: missing step" "$out" 'diff +a.md +numbered steps: it-IT=2 en-US=1'
check "parity: exit 1" "$out" 'exit=1'
page_it | sed 's/after=3/after=4/' > "$P/en-US/a.md"
out="$(par "$P")"
check "parity: marker key changed" "$out" 'diff +a.md +marker keys'
page_it | sed 's/    B -- Sì --> C\["Due"\]//' > "$P/en-US/a.md"
out="$(par "$P")"
check "parity: diagram arrow removed" "$out" 'diff +a.md +mermaid arrows'
out="$(par "$T/par/none")"
check "parity: missing folder exit 2" "$out" 'exit=2'

[ "$FAIL" = 0 ] && echo "ALL OK" || echo "FAILURES"
exit "$FAIL"
