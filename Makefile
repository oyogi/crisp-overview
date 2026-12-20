UUID = crisp-overview@oyogi.github.io
SOURCES = $(wildcard src/*.js) src/metadata.json
ZIP = dist/$(UUID).shell-extension.zip

.PHONY: all pack install uninstall lint clean

all: pack

pack: $(ZIP)

$(ZIP): $(SOURCES)
	@mkdir -p dist
	gnome-extensions pack src --force --out-dir=dist \
		$(foreach f,$(filter-out src/extension.js,$(wildcard src/*.js)),--extra-source=$(notdir $(f)))

install: $(ZIP)
	gnome-extensions install --force $(ZIP)

uninstall:
	gnome-extensions uninstall $(UUID)

lint:
	npx eslint

clean:
	rm -rf dist
