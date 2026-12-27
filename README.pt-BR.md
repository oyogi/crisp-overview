<div align="center">

<img src="media/icon.png" width="112" alt="">

# Crisp Overview

**Janelas mais nítidas na visão geral do GNOME.**

![GNOME 51](https://img.shields.io/badge/GNOME-51-4a86cf?logo=gnome&logoColor=white)
![Versão 1.1.1](https://img.shields.io/badge/version-1.1.1-62a0ea)
[![CI](https://github.com/oyogi/crisp-overview/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/oyogi/crisp-overview/actions/workflows/ci.yml)
[![Licença GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-1a5fb4)](LICENSE)

[Instalar](#instalar) · [Atualizar](#atualizar) · [Compatibilidade](#compatibilidade) · [English](README.md)

<img src="media/comparison.png" width="820" alt="Quatro janelas na visão geral do GNOME 51. Os detalhes ampliados mostram as letras borradas sem a extensão e nítidas com o Crisp Overview.">

*Texto e código em duas janelas, ampliados quatro vezes.*

</div>

Ao reduzir as janelas na visão geral, o GNOME pode borrar letras pequenas e
fazer linhas finas cintilarem. O Crisp Overview usa a GPU para filtrar a imagem
durante a animação. Quando a janela para, a extensão recalcula a prévia para
o tamanho exato que ela ocupa na tela.

<details>
<summary>Ver a abertura da visão geral em câmera lenta</summary>

<img src="media/motion.gif" width="820" alt="Letras ampliadas três vezes. A espessura dos traços oscila no GNOME 51 e se mantém estável com a extensão.">

</details>

## Instalar

Confira com `gnome-shell --version` se você usa o **GNOME 51**. Você também
precisa de Git, Make e `gnome-extensions`. Rode os comandos sem `sudo`.

```sh
git clone https://github.com/oyogi/crisp-overview.git
cd crisp-overview
make install
```

Encerre a sessão, entre de novo e ative **Crisp Overview** em **Extensões**.
Com um editor de texto aberto, pressione <kbd>Super</kbd>. Compare os traços
finos das letras com a extensão ligada e desligada.

## Atualizar

Na pasta do projeto, com a branch `main` selecionada, rode o comando abaixo.

```sh
git pull --ff-only origin main && make install
```

O instalador confere se os arquivos instalados correspondem aos do projeto.
Para repetir a conferência sem reinstalar, rode `make verify`.

Encerre a sessão e entre novamente para o GNOME carregar o código novo.
Confira a versão em **Extensões** ou com
`gnome-extensions info crisp-overview@oyogi.github.io`.

## Compatibilidade

O Crisp Overview funciona no GNOME 51 com janelas Wayland, X11 e HDR em
qualquer escala. Ele mantém os cantos e as sombras do Rounded Window Corners
Reborn. Enquanto processa uma prévia, suspende o filtro linear redundante e o
restaura se outro efeito assumir a janela ou se você desativar a extensão.

Se o GNOME reiniciar o Rounded Window Corners Reborn 26 com a visão geral
aberta, as sombras podem sumir até você sair e voltar à visão geral.

## Remover

Desative o **Crisp Overview** em **Extensões**. Na pasta do projeto, rode
`make uninstall`, encerre a sessão e entre novamente.

[Acessibilidade](ACCESSIBILITY.md) · [Testes em uma sessão isolada do GNOME](CONTRIBUTING.md#test-in-an-isolated-shell) · [GPL-2.0-or-later](LICENSE)

[Como contribuir](CONTRIBUTING.md) · [Relatar um problema](https://github.com/oyogi/crisp-overview/issues/new?template=bug.yml) · [Segurança](SECURITY.md)
