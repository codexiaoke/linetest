import { describe, expect, it } from 'vitest';
import { sanitizeCustomSceneHtml } from '../src/index.js';

describe('界面复刻 · 无 DOM 净化', () => {
  it('保留布局、列表、表格、只读控件和静态 SVG，统一重写属性与文字', () => {
    const clean = sanitizeCustomSceneHtml(
      '<main class=win><vendor>中文 &amp; 说明</vendor><ul><li>1</li></ul>' +
        '<table><tr><td colspan=2>单价</td></tr></table>' +
        '<button data-lt-id=save data-lt-press=none>保存</button><input value=\'a "b" &lt;c&gt;\' readonly>' +
        '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><path d="M1 1L5 5" fill="url(#g)"/></svg></main>',
      '.win > button { display: flex; color: var(--ink, #aaa) }',
    );
    expect(clean.html).toContain('<main class="win">中文 &amp; 说明<ul><li>1</li></ul>');
    expect(clean.html).toContain('<td colspan="2">单价</td>');
    expect(clean.html).toContain('data-lt-id="save" data-lt-press="none"');
    expect(clean.html).toContain('value="a &quot;b&quot; &lt;c&gt;" readonly=""');
    expect(clean.html).toContain('viewBox="0 0 10 10"');
    expect(clean.html).toContain('<linearGradient id="g">');
    expect(clean.html).toContain('fill="url(#g)"');
    expect(clean.css).toBe('.win > button{display:flex;color:var(--ink, #aaa)}');
    expect(clean.diagnostics).toEqual([]);
  });

  it('只保留页内引用、内嵌图片，不能用图片内容导航', () => {
    const png = 'data:image/png;base64,YQ==';
    const svg = 'data:image/svg+xml,%3Csvg%2F%3E';
    const clean = sanitizeCustomSceneHtml(
      '<img src="' +
        png +
        '"><img src="' +
        svg +
        '"><a href="#here">定位</a>' +
        '<a href="' +
        svg +
        '">跳转</a><img src="data:text/html;base64,YQ==">',
      '.a{background:url("' + png + '");filter:url(#soft);mask:url( #id )}',
    );
    expect(clean.html).toContain('src="' + png + '"');
    expect(clean.html).toContain('src="' + svg + '"');
    expect(clean.html).toContain('href="#here"');
    expect(clean.html).not.toContain('href="data:');
    expect(clean.html).not.toContain('text/html');
    expect(clean.css).toContain(png);
    expect(clean.css).toContain('filter:url(#soft)');
  });

  it('危险标签连内容移除，不能闭合宿主节点或通过 style 结束标签注入', () => {
    const clean = sanitizeCustomSceneHtml(
      '</div></foreignObject><ScRiPt>bad</sCrIpT><iframe>bad</iframe>' +
        '<object><object>bad</object>bad</object><embed src=x><link href=x><meta><base>' +
        '<form><input value="bad"></form><STYLE>.bad{}</style><script>bad</script>' +
        '<aside>保留</aside></div><script>bad',
    );
    expect(clean.html).toBe('<aside>保留</aside>');
    expect(clean.diagnostics).toContainEqual({ code: 'unsafe_tag', message: expect.any(String) });
  });

  it('阻断混写、无引号、实体协议、事件、替代资源与表单提交属性', () => {
    const clean = sanitizeCustomSceneHtml(
      '<a HREF=java&#x73;cript&colon;bad ONCLICK=bad>文字</a>' +
        '<img sRc=//bad/x srcset="bad 2x" oNeRrOr=bad><button formaction=bad data-lt-scene=bad autofocus>正常</button>' +
        '<img src="jav&#97;script:bad"><img src="file:///bad"><img src="../bad">',
    );
    expect(clean.html).not.toMatch(
      /bad|onclick|onerror|srcset|formaction|href|src=|data-lt-scene|autofocus/i,
    );
    expect(clean.diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['external_resource', 'unsafe_attribute']),
    );
  });

  it('内联 SVG 复用净化器，补上无引号链接、样式属性和 SVG 动画的过滤', () => {
    const clean = sanitizeCustomSceneHtml(
      '<svg><script>bad</script><foreignObject><div>bad</div></foreignObject>' +
        '<image xlink:href=//bad/><use href="&#106;avascript:bad"/><g onload=bad>' +
        '<path fill="u/**/rl(//bad)" style="transition:bad;stroke:red"/>' +
        '<animate attributeName="href" to="bad"/></g><use xlink:href="#ok"/></svg>',
    );
    expect(clean.html).not.toMatch(/bad|foreignObject|script|onload|animate|xlink:href/);
    expect(clean.html).toContain('stroke:red');
    expect(clean.html).toContain('href="#ok"');
    expect(clean.diagnostics.map((item) => item.code)).toContain('unsafe_svg');
  });
});

describe('界面复刻 · 样式边界', () => {
  it.each([
    'color-scheme:light dark',
    'COLOR-SCHEME:dark !important',
    'background:LiGhT-DaRk(white, black)',
    '--ink:var(--fg,light-/**/dark(red,blue))',
    'color:if(media(prefers-color-scheme:dark):white;else:black)',
    '--bg:if(media((PREFERS-COLOR-SCHEME: light)):red;else:blue)',
    'border:1px solid ButtonFace',
    '--ink:Canvas',
    'color:var(--ink,canvasTEXT)',
    'background:linear-gradient(red,Field)',
    'outline-color:AccentColorText',
    'box-shadow:0 0 8px ThreeDLightShadow',
  ])('内联和样式表都移除依赖外观的声明并只提示一次 %s', (rule) => {
    const clean = sanitizeCustomSceneHtml(
      '<input style="color:blue;' + rule + ';width:10px">',
      'input{color:blue;' + rule + ';width:10px}',
    );
    expect(clean.html).toBe('<input style="color:blue;width:10px"/>');
    expect(clean.css).toBe('input{color:blue;width:10px}');
    expect(clean.diagnostics).toEqual([{ code: 'color_scheme', message: expect.any(String) }]);
  });

  it('保留字符串、完整标识符、自定义属性和页内图形引用', () => {
    const safe =
      '--canvas:red;color:var(--canvas);font-family:canvasColor,ui-Field,画布Canvas;width:if(style(--wide:1):70%;else:40%)';
    const clean = sanitizeCustomSceneHtml(
      '<div style="' + safe + ';font-family:&quot;Canvas&quot;"></div>',
      '.x{' + safe + '}div::before{content:"Canvas light-dark()"}svg{fill:url(#Mark)}',
    );
    expect(clean.html).toBe('<div style="' + safe + ';font-family:&quot;Canvas&quot;"></div>');
    expect(clean.css).toBe(
      '.x{' + safe + '}div::before{content:"Canvas light-dark()"}svg{fill:url(#Mark)}',
    );
    expect(clean.diagnostics).toEqual([]);
  });

  it('整块剥离导入、字体、关键帧，保留相邻合法规则', () => {
    const { css } = sanitizeCustomSceneHtml(
      '',
      '@Import "bad";@font-face{src:url(bad)}' +
        '@keyframes bad{from{opacity:0}to{opacity:1}}@-webkit-keyframes bad{50%{top:1px}}' +
        '.win{font-family:"宋体";color:red}',
    );
    expect(css).toBe('.win{font-family:"宋体";color:red}');
  });

  it.each([
    'transition-property:bad',
    '-webkit-animation:bad',
    'an/**/imation-duration:bad',
    'anim\\61 tion:bad',
    'behavior:bad',
    '-moz-binding:bad',
    'width:ex/**/pression(bad)',
    'mask:u/**/rl( //bad )',
    'background:url(\u00a0#bad)',
    'filter:u\\72l(//bad)',
    'background:URL( "//bad" )',
    "background-image:url( 'https://bad' )",
    'background:image-set("bad" 1x)',
    'list-style: url(file:///bad)',
    'color:expression(bad)',
  ])('style 和 css 一致过滤 %s', (rule) => {
    const inline = rule.replaceAll('"', '&quot;');
    const clean = sanitizeCustomSceneHtml(
      '<div style="color:blue;' + inline + '"></div>',
      '.a{color:blue;' + rule + '}',
    );
    expect(clean.html).toBe('<div style="color:blue"></div>');
    expect(clean.css).toBe('.a{color:blue}');
    expect(clean.diagnostics.length).toBeGreaterThan(0);
  });

  it.each([
    '}body{color:red}{',
    '.x{color:red',
    '.x{color:red}}body{display:none}',
    '.x{color:var(--a}',
    '.x{content:"}',
    '/*',
    '.x{content:"]" /* } */',
  ])('结构不完整时拒绝整张样式表 %s', (bad) => {
    const clean = sanitizeCustomSceneHtml('', '.ok{color:red}' + bad);
    expect(clean.css).toBe('');
    expect(clean.diagnostics.map((item) => item.code)).toContain('css_unbalanced');
  });

  it('拒绝 style 原始文本逃逸，不能靠转义大括号破坏作用域', () => {
    const clean = sanitizeCustomSceneHtml(
      '',
      '.a{content:"</style><script>bad</script>";color:blue}.b{--v:\\};padding:0}',
    );
    expect(clean.css).toBe('.a{color:blue}.b{padding:0}');
  });

  it('保留 3D、全透明和画布并提示，剥离两种来源的 will-change 并提示一次', () => {
    const clean = sanitizeCustomSceneHtml(
      '<canvas style="transform:rotateY(3deg);Will-Change:transform!important"></canvas>',
      '.text{opacity:0;will-/**/change:opacity;perspective:400px}',
    );
    expect(clean.html).toContain('<canvas style="transform:rotateY(3deg)">');
    expect(clean.css).toBe('.text{opacity:0;perspective:400px}');
    expect(clean.diagnostics.map((item) => item.code).sort()).toEqual([
      'canvas',
      'hidden_opacity',
      'transform_3d',
      'will_change',
    ]);
  });
});

it('内联、规则、自定义属性与回退值不允许随机函数，保留确定样式与字面量', () => {
  const clean = sanitizeCustomSceneHtml(
    '<div style="left:RaNdom(0px,90px);--x:ran/**/dom(1px,2px);top:var(--x,12px)"></div>',
    'div{--y:random-item(--a,1,2);opacity:var(--y,1);width:calc(20px + random(1px,2px));height:var(--h,random(1px,2px))}div::before{content:"random()"}',
  );
  expect(clean.html).toBe('<div style="top:var(--x,12px)"></div>');
  expect(clean.css).toBe('div{opacity:var(--y,1)}div::before{content:"random()"}');
  expect(clean.diagnostics.map((item) => item.code)).toEqual(['css_random']);
});

it('内联 SVG 几何声明和读取任意 CSS 标记的 attr 不能绕过随机函数净化', () => {
  const clean = sanitizeCustomSceneHtml(
    '<svg><rect x="random(1px,100px)" width="random(10px,100px)" height="20"/><line x1="random(1px,100px)" x2="10"/></svg>' +
      '<div title="random(10px,20px)" style="left:attr(title type(*))"></div>',
    'div::after{content:attr(title)}',
  );
  expect(clean.html).toContain('<rect height="20">');
  expect(clean.html).toContain('<line x2="10">');
  expect(clean.html).not.toContain('left:');
  expect(clean.css).toBe('div::after{content:attr(title)}');
  expect(clean.diagnostics.map((d) => d.code)).toContain('css_random');
});
