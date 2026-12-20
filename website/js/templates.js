/* global window, document, IntersectionObserver */
(function () {
  'use strict';

  const i18n = window.LinetestI18n;
  const templates = window.LinetestTemplates;
  const english = window.LinetestTemplatesEn;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const grid = document.querySelector('.template-grid');
  const filters = document.querySelector('.template-filters');
  const cardTemplate = document.getElementById('template-card');
  const dialog = document.querySelector('.template-dialog');
  const player = dialog.querySelector('video');
  const close = dialog.querySelector('.template-close');
  let opener;

  function categoryName(category) {
    if (!category) return i18n.t('templates.all');
    return (i18n.getLang() === 'en' && english.categories[category]) || category;
  }

  function fillCopy(element, item) {
    const en = i18n.getLang() === 'en' && english.templates[item.id];
    element.querySelector('.template-category').textContent = categoryName(item.category);
    element.querySelector('.template-title').textContent = en?.title || item.title;
    element.querySelector('.template-description').textContent =
      en?.description || item.description;
  }

  // 卡片共用一个静音播放器。移走指针、切换分类或进入浮层时释放媒体，立即露出原封面。
  const preview = document.createElement('video');
  preview.muted = true;
  preview.loop = true;
  preview.playsInline = true;
  preview.preload = 'none';
  preview.setAttribute('aria-hidden', 'true');

  function release(video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  function stopPreview() {
    if (!preview.parentNode) return;
    preview.remove();
    release(preview);
  }

  function playPreview(card, item) {
    if (reduced.matches || opener || card.contains(preview)) return;
    stopPreview();
    preview.src = item.preview;
    card.querySelector('.template-media').append(preview);
    // 快速移过卡片时，旧的 play 请求可能在新样片开始后才被取消。
    preview.play().catch(() => {});
  }

  function openPreview(card, item) {
    stopPreview();
    opener = card;
    fillCopy(dialog, item);
    dialog.dataset.ratio = item.aspectRatio;
    player.muted = true;
    player.poster = item.cover;
    player.src = item.preview;
    dialog.showModal();
    if (!reduced.matches) player.play().catch(() => {});
  }

  close.addEventListener('click', () => dialog.close());
  dialog.querySelector('a').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    release(player);
    // 触屏浏览器不一定在点击时聚焦按钮。恢复焦点期间不再触发卡片预览。
    opener.focus({ preventScroll: true });
    opener = null;
  });
  reduced.addEventListener('change', () => {
    if (reduced.matches) {
      stopPreview();
      player.pause();
    }
  });

  // 浏览器原生懒加载可能跨过整屏工作台提前取图，靠近模板区时再提供地址。
  const covers =
    'IntersectionObserver' in window &&
    new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          target.src = target.dataset.cover;
          covers.unobserve(target);
        }
      },
      { rootMargin: '200px' },
    );

  function createCard(item) {
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    card.dataset.ratio = item.aspectRatio;
    card.querySelector('.template-format').textContent = item.aspectRatio;
    const image = card.querySelector('img');
    if (covers) {
      image.dataset.cover = item.cover;
      covers.observe(image);
    } else image.src = item.cover;

    card.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') playPreview(card, item);
    });
    card.addEventListener('focus', () => {
      if (card.matches(':focus-visible')) playPreview(card, item);
    });
    function leave() {
      if (card.contains(preview)) stopPreview();
    }
    card.addEventListener('pointerleave', leave);
    card.addEventListener('blur', leave);
    card.addEventListener('click', () => openPreview(card, item));
    grid.append(card);
    return card;
  }

  const cards = templates.map(createCard);
  const categories = new Set(templates.map((item) => item.category));
  const ordered = Object.keys(english.categories).filter((name) => categories.has(name));
  for (const category of new Set(['', ...ordered, ...categories])) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.category = category;
    button.setAttribute('aria-pressed', String(!category));
    button.addEventListener('click', () => {
      stopPreview();
      for (const other of filters.children)
        other.setAttribute('aria-pressed', String(other === button));
      cards.forEach((card, index) => {
        card.hidden = Boolean(category && category !== templates[index].category);
      });
    });
    filters.append(button);
  }

  // 只换文字，保留当前分类、焦点和正在播放的样片。
  function translate() {
    for (const button of filters.children)
      button.textContent = categoryName(button.dataset.category);
    cards.forEach((card, index) => fillCopy(card, templates[index]));
    if (opener) fillCopy(dialog, templates[cards.indexOf(opener)]);
    close.setAttribute('aria-label', i18n.t('templates.close'));
  }

  translate();
  i18n.onChange(translate);
})();
