UUID = crisp-overview@oyogi.github.io
ZIP = dist/$(UUID).shell-extension.zip
EXTENSIONS = $${XDG_DATA_HOME:-$$HOME/.local/share}/gnome-shell/extensions

.PHONY: all pack install verify uninstall lint test clean

all: pack

pack:
	@mkdir -p dist
	gnome-extensions pack src --force --out-dir=dist \
		$(foreach f,$(filter-out src/extension.js,$(wildcard src/*.js)),--extra-source=$(notdir $(f)))

# gnome-extensions moves a directory out of its cache. keep that move on one filesystem.
install: pack
	@set -eu; \
	mkdir -p "$(EXTENSIONS)"; \
	cache=$$(mktemp -d "$(EXTENSIONS)/.crisp-overview.XXXXXX"); \
	trap 'rm -rf -- "$$cache"' EXIT; \
	XDG_CACHE_HOME="$$cache" gnome-extensions install --force "$(ZIP)"
	@$(MAKE) --no-print-directory verify
	@echo "Log out and back in to load the installed version."

verify:
	@diff -qr src "$(EXTENSIONS)/$(UUID)"
	@echo "Installed files match this checkout."

uninstall:
	gnome-extensions uninstall $(UUID)

lint:
	npx eslint

test:
	bash tests/overview.sh

clean:
	rm -rf dist
