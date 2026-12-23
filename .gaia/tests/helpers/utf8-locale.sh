# shellcheck shell=bash
# use_utf8_locale: export an installed UTF-8 locale for the rest of the test,
# or skip it. In a byte locale characters are bytes, so a case about multibyte
# text would prove nothing there.
use_utf8_locale() {
  local name
  while IFS= read -r name; do
    if [ "$(LC_ALL="$name" bash -c 'text=é; printf %s "${#text}"' 2>/dev/null)" = 1 ]; then
      export LC_ALL="$name"
      return 0
    fi
  done < <(locale -a 2>/dev/null | grep -Ei 'utf-?8$')
  skip "no UTF-8 locale is installed"
}
