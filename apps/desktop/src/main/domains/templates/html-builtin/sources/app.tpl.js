/** 目标 ID 同时供光标、按压态和点击音效使用，入点按片段时长等比换算。 */
export function pointerPath(ctx) {
  const { activeIndex, items } = ctx.props;
  if (!Number.isInteger(activeIndex) || activeIndex < 0 || activeIndex >= items.length) {
    throw new Error('目标行超出设置项范围');
  }
  return [
    { at: ctx.durationSec * 0.09, x: 0.52, y: 0.3 },
    { at: ctx.durationSec * 0.36, target: 'setting-' + activeIndex, click: true },
  ];
}

function defaultActionLabel(action) {
  if (action === 'disable') return '已关闭';
  if (action === 'tap') return '已选中';
  return '已开启';
}

function phoneTopBar(appName, w) {
  const island =
    '<div style="width:154px;height:34px;border-radius:999px;background:#0b0e14;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,0.12)"></div>';
  const icons =
    '<svg width="86" height="22" viewBox="0 0 86 22" fill="none">' +
    '<rect x="2" y="12" width="4" height="8" rx="1.5" fill="currentColor"/>' +
    '<rect x="9" y="9" width="4" height="11" rx="1.5" fill="currentColor"/>' +
    '<rect x="16" y="6" width="4" height="14" rx="1.5" fill="currentColor"/>' +
    '<rect x="23" y="2" width="4" height="18" rx="1.5" fill="currentColor"/>' +
    '<rect x="44" y="4" width="32" height="14" rx="4" stroke="currentColor" stroke-width="2"/>' +
    '<rect x="47" y="7" width="22" height="8" rx="2" fill="currentColor"/>' +
    '<rect x="78" y="8" width="4" height="6" rx="1.5" fill="currentColor"/></svg>';
  const status =
    `<div class="row" style="height:54px;padding:6px 6px 0;color:var(--soft)">` +
    `<span class="mono" style="font-size:22px;font-weight:700;color:var(--ink)">09:41</span>${island}${icons}</div>`;
  const title = `<div class="row" style="height:76px;padding:0 6px">${text(appName, w - 210, 44, 'font-weight:850')}<span style="color:var(--key);font-size:38px">•••</span></div>`;
  return status + title;
}

function desktopTopBar(appName, w) {
  const dots =
    '<div class="hstack" style="gap:10px">' +
    '<span style="width:16px;height:16px;border-radius:50%;background:#ff5f57;display:inline-block"></span>' +
    '<span style="width:16px;height:16px;border-radius:50%;background:#febc2e;display:inline-block"></span>' +
    '<span style="width:16px;height:16px;border-radius:50%;background:#28c840;display:inline-block"></span></div>';
  return (
    `<div class="row" style="height:64px;border-bottom:1.5px solid var(--border);padding:0 8px">` +
    `${dots}${text(appName, w - 260, 32, 'font-weight:750;color:var(--soft)')}<span style="width:68px"></span></div>`
  );
}

function layout(ctx, g) {
  const {
    appName,
    stepBadge,
    headline,
    items,
    activeIndex,
    action = 'enable',
    device = 'phone',
    statusLabel = '',
    tip = '',
  } = ctx.props;
  const isPhone = device !== 'desktop';
  const w = g.tall ? g.span : 860;
  const left = g.tall ? g.x : g.x + g.span - w;
  const h = g.tall ? 776 : 704;
  const top = g.tall ? g.y + 394 : g.y + 30;
  const labelWidth = g.tall ? g.span : 736;
  const heading = esc(headline);
  const split = heading.indexOf('，') + 1;
  const breakAtComma =
    !g.tall && split > 0 && split < heading.length && Math.max(split, heading.length - split) <= 8;
  const title = breakAtComma ? heading.slice(0, split) + '<br>' + heading.slice(split) : heading;
  const clickAt = dur(ctx) * 0.36;
  const chromeTop = isPhone ? 132 : 68;
  const chromeBottom = isPhone ? 40 : 20;
  const rowH = Math.floor((h - chromeTop - chromeBottom - 24) / items.length);
  const badgeText = String(statusLabel || '').trim() || defaultActionLabel(action);

  const rows = items
    .map((value, i) => {
      const id = 'setting-' + i;
      const age = ctx.ui?.since(id) ?? -1;
      const clicked = i === activeIndex && age >= 0.075;
      const press = i === activeIndex && ctx.ui?.pressed(id);
      const slide = ctx.motion.smoothstep(0.075, 0.28, age);
      const isOn =
        action === 'disable'
          ? i === activeIndex
            ? slide < 0.5
            : false
          : action === 'enable'
            ? i === activeIndex && slide >= 0.5
            : false;
      const knobPos =
        action === 'disable' ? (i === activeIndex ? 38 * (1 - slide) : 0) : i === activeIndex ? 38 * slide : 0;
      const control =
        action === 'tap'
          ? `<div data-lt-id="${id}" style="margin-left:18px;width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:${clicked ? 'var(--key)' : 'var(--wash)'};color:${clicked ? 'var(--base)' : 'var(--soft)'};font-size:24px;font-weight:850">${clicked ? '✓' : '›'}</div>`
          : `<div data-lt-id="${id}" style="margin-left:18px;width:88px;padding:6px;background:${isOn ? 'var(--key)' : 'var(--line)'};border-radius:30px"><div style="width:38px;height:38px;background:var(--base);border-radius:50%;margin-left:${knobPos.toFixed(1)}px;box-shadow:0 2px 6px rgba(0,0,0,0.22)"></div></div>`;
      const pill = clicked
        ? `<span class="pill" style="font-size:24px;${action === 'disable' ? 'background:var(--ink)' : ''}">${esc(badgeText)}</span>`
        : '';
      const rowBg = clicked
        ? 'var(--key-soft)'
        : press
          ? 'var(--wash)'
          : 'transparent';
      return (
        `<div class="row" style="height:${rowH}px;border-top:1.5px solid var(--border);padding:0 18px;border-radius:18px;background:${rowBg}">` +
        `${text(value, w - 380, Math.min(38, rowH * 0.42), clicked ? 'font-weight:800' : 'font-weight:600')}` +
        `<div class="hstack" style="gap:14px">${pill}${control}</div></div>`
      );
    })
    .join('');

  const homeBar = isPhone
    ? '<div style="height:40px;display:flex;align-items:center;justify-content:center"><div style="width:168px;height:7px;border-radius:999px;background:var(--line)"></div></div>'
    : '';
  const explainParts = [];
  if (String(stepBadge || '').trim()) {
    explainParts.push(`<span class="pill" style="font-size:30px">${esc(stepBadge)}</span>`);
  }
  explainParts.push(
    `<div style="font-size:${fit(headline, labelWidth * 1.85, g.tall ? 66 : 76)}px;white-space:normal;word-break:break-all;text-wrap:balance;font-weight:850;line-height:1.42">${title}</div>`,
  );
  if (String(tip || '').trim()) {
    explainParts.push(text(tip, labelWidth, 34, 'color:var(--soft);font-weight:500'));
  }

  const fade = exitFade(ctx);
  const focusP = ctx.motion.smoothstep(clickAt - 0.35, clickAt + 0.15, ctx.timeSec);
  const releaseP = ctx.motion.smoothstep(clickAt + 1.4, dur(ctx) - 0.25, ctx.timeSec);
  const zoomAmt = Math.max(0, focusP - releaseP * 0.65);
  const deviceRadius = isPhone ? 52 : 28;
  const deviceShell = `padding:${isPhone ? '12px 34px 0' : '10px 30px 16px'};border:2.5px solid var(--border);border-radius:${deviceRadius}px;background:var(--surface);box-shadow:var(--shadow);opacity:${fade.toFixed(3)}`;

  return {
    pointerStyle: isPhone ? 'touch' : 'cursor',
    camera: {
      x: 0.5 + (g.tall ? 0 : 0.018 * zoomAmt),
      y: 0.5 + (g.tall ? 0.014 * zoomAmt : -0.006 * zoomAmt),
      zoom: 1 + 0.045 * zoomAmt,
    },
    highlights: [{ target: 'setting-' + activeIndex, kind: 'glow', from: clickAt - 0.12, to: clickAt + 1.3 }],
    items: [
      tile(
        'explain',
        [g.x, g.y + (g.tall ? 0 : 80), labelWidth, g.tall ? 350 : 560],
        `justify-content:space-evenly;opacity:${fade.toFixed(3)}`,
        explainParts.join(''),
      ),
      tile(
        'settings',
        [left, top, w, h],
        deviceShell,
        (isPhone ? phoneTopBar(appName, w - 68) : desktopTopBar(appName, w - 60)) + rows + homeBar,
      ),
    ],
  };
}
