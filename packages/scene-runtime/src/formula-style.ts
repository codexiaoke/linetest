/* The MIT License (MIT)

Copyright (c) 2013-2020 Khan Academy and other contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE. */
// 取自已锁定的 KaTeX 结构排版规则。省略字体与外部资源，保留公式自身的上下标和伸缩布局。
const STRUCTURE = String.raw`
.katex {line-height: 1.2; position: relative; text-indent: 0; text-rendering: auto}
.katex * {border-color: currentColor}
.katex .katex-mathml {position: absolute; clip-path: inset(50%); padding: 0; border: 0; height: 1px; width: 1px; overflow: hidden}
.katex .katex-html > .katex-newline {display: block}
.katex .katex-base {position: relative; display: inline-block; white-space: nowrap; width: -webkit-min-content; width: -moz-min-content; width: min-content}
.katex .katex-strut {display: inline-block}
.katex .textbf {font-weight: bold}
.katex .textit {font-style: italic}
.katex .mathnormal {font-style: italic}
.katex .mathit {font-style: italic}
.katex .mathrm {font-style: normal}
.katex .mathbf {font-weight: bold}
.katex .boldsymbol {font-weight: bold; font-style: italic}
.katex .mathboldfrak, .katex .textboldfrak {font-weight: bold}
.katex .mathboldsf, .katex .textboldsf {font-weight: bold}
.katex .mathsfit, .katex .mathitsf, .katex .textitsf {font-style: italic}
.katex .mainrm {font-style: normal}
.katex .vlist-t {display: inline-table; table-layout: fixed; border-collapse: collapse}
.katex .vlist-r {display: table-row}
.katex .vlist {display: table-cell; vertical-align: bottom; position: relative}
.katex .vlist > span {display: block; height: 0; position: relative}
.katex .vlist > span > span {display: inline-block}
.katex .vlist > span > .pstrut {overflow: hidden; width: 0}
.katex .vlist-t2 {margin-right: -2px}
.katex .vlist-s {display: table-cell; vertical-align: bottom; font-size: 1px; width: 2px; min-width: 2px}
.katex .katex-vbox {display: inline-flex; flex-direction: column; align-items: baseline}
.katex .katex-thinbox {display: inline-flex; flex-direction: row; width: 0; max-width: 0}
.katex .msupsub {text-align: left}
.katex .mfrac > span > span {text-align: center}
.katex .mfrac .frac-line {display: inline-block; width: 100%; border-bottom-style: solid}
.katex .mfrac .frac-line, .katex .katex-overline .overline-line, .katex .katex-underline .underline-line, .katex .katex-hline, .katex .katex-hdashline, .katex .katex-rule {min-height: 1px}
.katex .mspace {display: inline-block}
.katex .katex-smash {display: inline; line-height: 0}
.katex .llap, .katex .rlap, .katex .clap {width: 0; position: relative}
.katex .llap > .katex-inner, .katex .rlap > .katex-inner, .katex .clap > .katex-inner {position: absolute}
.katex .llap > .katex-fix, .katex .rlap > .katex-fix, .katex .clap > .katex-fix {display: inline-block}
.katex .llap > .katex-inner {right: 0}
.katex .rlap > .katex-inner, .katex .clap > .katex-inner {left: 0}
.katex .clap > .katex-inner > span {margin-left: -50%; margin-right: 50%}
.katex .katex-rule {display: inline-block; border: solid 0; position: relative}
.katex .katex-overline .overline-line, .katex .katex-underline .underline-line, .katex .katex-hline {display: inline-block; width: 100%; border-bottom-style: solid}
.katex .katex-hdashline {display: inline-block; width: 100%; border-bottom-style: dashed}
.katex .sqrt > .katex-root {margin-left: 0.2777777778em; margin-right: -0.5555555556em}
.katex .nulldelimiter {display: inline-block; width: 0.12em}
.katex .delimcenter {position: relative}
.katex .op-symbol {position: relative}
.katex .op-limits > .vlist-t {text-align: center}
.katex .katex-accent > .vlist-t {text-align: center}
.katex .katex-accent .accent-body {position: relative}
.katex .katex-accent .accent-body:not(.accent-full) {width: 0}
.katex .katex-overlay {display: block}
.katex .mtable .vertical-separator {display: inline-block; min-width: 1px}
.katex .mtable .arraycolsep {display: inline-block}
.katex .mtable .col-align-c > .vlist-t {text-align: center}
.katex .mtable .col-align-l > .vlist-t {text-align: left}
.katex .mtable .col-align-r > .vlist-t {text-align: right}
.katex .svg-align {text-align: left}
.katex svg {display: block; position: absolute; width: 100%; height: inherit; fill: currentColor; stroke: currentColor}
.katex svg path {stroke: none}
.katex svg {fill-rule: nonzero; fill-opacity: 1; stroke-width: 1; stroke-linecap: butt; stroke-linejoin: miter; stroke-miterlimit: 4; stroke-dasharray: none; stroke-dashoffset: 0; stroke-opacity: 1}
.katex img {border-style: none; min-width: 0; min-height: 0; max-width: none; max-height: none}
.katex .katex-stretchy {width: 100%; display: block; position: relative; overflow: hidden}
.katex .katex-stretchy::before, .katex .katex-stretchy::after {content: ""}
.katex .hide-tail {width: 100%; position: relative; overflow: hidden}
.katex .halfarrow-left {position: absolute; left: 0; width: 50.2%; overflow: hidden}
.katex .halfarrow-right {position: absolute; right: 0; width: 50.2%; overflow: hidden}
.katex .brace-left {position: absolute; left: 0; width: 25.1%; overflow: hidden}
.katex .brace-center {position: absolute; left: 25%; width: 50%; overflow: hidden}
.katex .brace-right {position: absolute; right: 0; width: 25.1%; overflow: hidden}
.katex .x-arrow-pad {padding: 0 0.5em}
.katex .cd-arrow-pad {padding: 0 0.55556em 0 0.27778em}
.katex .x-arrow, .katex .mover, .katex .munder {text-align: center}
.katex .boxpad {padding: 0 0.3em}
.katex .fbox, .katex .fcolorbox {box-sizing: border-box; border: 0.04em solid}
.katex .cancel-pad {padding: 0 0.2em}
.katex .cancel-lap {margin-left: -0.2em; margin-right: -0.2em}
.katex .katex-sout {border-bottom-style: solid; border-bottom-width: 0.08em}
.katex .angl {box-sizing: border-box; border-top: 0.049em solid; border-right: 0.049em solid; margin-right: 0.03889em}
.katex .anglpad {padding: 0 0.03889em}
.katex .reflectbox {display: inline-block; transform: scaleX(-1)}
.katex .eqn-num::before {counter-increment: katexEqnNo; content: "(" counter(katexEqnNo) ")"}
.katex .mml-eqn-num::before {counter-increment: mmlEqnNo; content: "(" counter(mmlEqnNo) ")"}
.katex .mtr-glue {width: 50%}
.katex .cd-vert-arrow {display: inline-block; position: relative}
.katex .cd-label-left {display: inline-block; position: absolute; right: calc(50% + 0.3em); text-align: left}
.katex .cd-label-right {display: inline-block; position: absolute; left: calc(50% + 0.3em); text-align: right}
.katex-display {display: block; margin: 1em 0; text-align: center}
.katex-display > .katex {display: block; text-align: center; white-space: nowrap}
.katex-display > .katex > .katex-html {display: block; position: relative}
.katex-display > .katex > .katex-html > .katex-tag {position: absolute; right: 0}
.katex-display.leqno > .katex > .katex-html > .katex-tag {left: 0; right: auto}
.katex-display.fleqn > .katex {text-align: left; padding-left: 2em}
`;
const SIZES = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.44, 1.728, 2.074, 2.488];
const sizing = SIZES.flatMap((base, i) =>
  SIZES.map(
    (size, j) =>
      '.katex :is(.katex-sizing,.fontsize-ensurer).reset-size' +
      (i + 1) +
      '.size' +
      (j + 1) +
      '{font-size:' +
      size / base +
      'em}',
  ),
).join('');
export const FORMULA_STYLE = STRUCTURE + sizing;
