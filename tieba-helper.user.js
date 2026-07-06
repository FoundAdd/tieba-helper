// ==UserScript==
// @name         贴吧助手
// @namespace    https://tieba.baidu.com/
// @version      1.10.9
// @description  右侧呼出面板管理贴吧浏览增强功能，支持隐藏右侧边栏、沉浸阅读、紧凑模式、隐藏楼中楼预览、按正文内容隐藏评论、缩小评论图片、悬浮预览图片和单条倒观。
// @match        https://tieba.baidu.com/*
// @match        http://tieba.baidu.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const APP_ID = 'tm-tieba-helper';
  const HIDDEN_CLASS = 'tm-hide-lzl-preview';
  const CONTENT_HIDDEN_CLASS = 'tm-hide-comment-by-content';
  const IMAGE_SCALE_CLASS = 'tm-scale-comment-images';
  const IMAGE_PREVIEW_CLASS = 'tm-comment-image-preview';
  const REVERSE_BUTTON_CLASS = 'tm-reverse-comment-button';
  const COMPACT_MODE_CLASS = 'tm-tieba-compact-mode';
  const HIDE_RIGHT_SIDEBAR_CLASS = 'tm-hide-right-sidebar';
  const IMMERSIVE_SCOPE_CLASS = 'tm-immersive-reading-active';
  const IMMERSIVE_TOGGLE_CLASS = 'tm-immersive-reading-toggle';
  const IMMERSIVE_HIDDEN_CLASS = 'tm-immersive-reading-hidden';
  const IMMERSIVE_KEEP_CLASS = 'tm-immersive-reading-keep';
  const IMMERSIVE_AVATAR_CLASS = 'tm-immersive-reading-avatar';
  const IMMERSIVE_MINI_AVATAR_CLASS = 'tm-immersive-reading-mini-avatar';
  const IMMERSIVE_AVATAR_ROW_CLASS = 'tm-immersive-reading-avatar-row';
  const IMMERSIVE_STATE_ATTR = 'data-tieba-helper-immersive';
  const STORAGE_KEY = 'tm-tieba-helper-settings';

  const DEFAULT_SETTINGS = {
    hideRightSidebar: true,
    showImmersiveReadingToggle: true,
    compactMode: true,
    hideLzlPreview: true,
    hideByContent: true,
    hideContentRules: ['3'],
    scaleCommentImages: true,
    previewCommentImages: true,
    showReverseButtons: true,
    panelOpen: false
  };

  let settings = loadSettings();
  let observer = null;
  let applyScheduled = false;
  let previewOverlay = null;
  let previewImage = null;
  let currentPreviewWrapper = null;
  let currentPreviewTarget = null;
  let currentPreviewUrl = '';
  let previewEventsInstalled = false;
  const richTextSnapshots = new WeakMap();
  const avatarMoveSnapshots = new WeakMap();
  let ui = null;

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return normalizeSettings({ ...DEFAULT_SETTINGS, ...saved });
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function normalizeSettings(value) {
    const rules = Array.isArray(value.hideContentRules)
      ? value.hideContentRules
      : DEFAULT_SETTINGS.hideContentRules;

    return {
      ...value,
      panelOpen: false,
      hideContentRules: normalizeRules(rules)
    };
  }

  function normalizeText(text) {
    return String(text || '').trim().replace(/\s+/g, ' ');
  }

  function normalizeRules(rules) {
    return Array.from(new Set(rules.map(normalizeText).filter(Boolean)));
  }

  function isTiebaThreadPage() {
    const pathname =
      window.location && window.location.pathname
        ? window.location.pathname
        : typeof location !== 'undefined'
          ? location.pathname
          : '';

    return /^\/p\//.test(pathname);
  }

  function reverseText(text) {
    return Array.from(String(text || '')).reverse().join('');
  }

  function collectTextNodes(root) {
    const nodes = [];

    function walk(node) {
      if (!node) return;

      if (node.nodeType === 3) {
        nodes.push(node);
        return;
      }

      if (node.nodeType !== 1 && node !== root) return;

      const tagName = node.tagName || '';
      if (/^(SCRIPT|STYLE|TEXTAREA|INPUT)$/.test(tagName)) return;

      Array.from(node.childNodes || []).forEach(walk);
    }

    walk(root);
    return nodes;
  }

  function createRichTextSnapshot(root) {
    const nodes = collectTextNodes(root);

    if (nodes.length === 0) {
      return {
        type: 'element',
        value: root.textContent || ''
      };
    }

    return {
      type: 'nodes',
      nodes,
      values: nodes.map((node) => node.nodeValue || '')
    };
  }

  function getSnapshotText(snapshot) {
    return snapshot.type === 'nodes' ? snapshot.values.join('') : snapshot.value;
  }

  function setSnapshotText(root, snapshot, text) {
    if (snapshot.type === 'element') {
      root.textContent = text;
      return;
    }

    const chars = Array.from(text);
    let offset = 0;

    snapshot.nodes.forEach((node, index) => {
      const length = Array.from(snapshot.values[index] || '').length;
      node.nodeValue = chars.slice(offset, offset + length).join('');
      offset += length;
    });
  }

  function getCommentRichText(comment) {
    return comment.querySelector('.comment-content .pb-rich-text');
  }

  function ensureRichTextSnapshot(richText) {
    if (!richTextSnapshots.has(richText)) {
      richTextSnapshots.set(richText, createRichTextSnapshot(richText));
    }

    return richTextSnapshots.get(richText);
  }

  function toggleSingleCommentReverse(comment) {
    const richText = getCommentRichText(comment);
    if (!richText) return;

    const snapshot = ensureRichTextSnapshot(richText);
    const isActive = richText.getAttribute('data-tieba-helper-reversed') === '1';
    const originalText = getSnapshotText(snapshot);
    const targetText = isActive ? originalText : reverseText(originalText);

    setSnapshotText(richText, snapshot, targetText);
    richText.setAttribute('data-tieba-helper-reversed', isActive ? '0' : '1');
  }

  function createReverseButton(comment) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = REVERSE_BUTTON_CLASS;
    button.textContent = '倒观';
    button.title = '切换这条评论正文的前后顺序';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleSingleCommentReverse(comment);
    });

    return button;
  }

  function findReverseButtonHost(comment) {
    return (
      comment.querySelector('.comment-desc-right') ||
      comment.querySelector('.pc-pb-comments-desc') ||
      comment.querySelector('.comment-content') ||
      comment
    );
  }

  function insertReverseButton(comment, button) {
    const reply = comment.querySelector('.reply-container');

    if (reply && reply.parentElement) {
      reply.parentElement.insertBefore(button, reply.nextSibling);
      return;
    }

    findReverseButtonHost(comment).appendChild(button);
  }

  function installReverseButtons() {
    if (!isTiebaThreadPage()) return;

    if (!settings.showReverseButtons) {
      document.querySelectorAll(`.${REVERSE_BUTTON_CLASS}`).forEach((button) => button.remove());
      return;
    }

    document.querySelectorAll('.pb-comment-item, .pb-lzl-item').forEach((comment) => {
      if (comment.querySelector(`.${REVERSE_BUTTON_CLASS}`)) return;
      if (!getCommentRichText(comment)) return;

      insertReverseButton(comment, createReverseButton(comment));
    });
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  }

  function installPageStyle() {
    if (document.getElementById(`${APP_ID}-page-style`)) return;

    const style = document.createElement('style');
    style.id = `${APP_ID}-page-style`;
    style.textContent = `
      .${HIDDEN_CLASS} > .pb-lzl-item {
        display: none !important;
      }

      .${HIDE_RIGHT_SIDEBAR_CLASS} .right-nav-bar {
        display: none !important;
      }

      .${IMMERSIVE_TOGGLE_CLASS} {
        display: inline-flex !important;
        align-items: center;
        gap: 6px;
        margin-left: 8px;
        color: var(--cos-color-text-tiny);
        cursor: pointer;
        font-size: 14px;
        line-height: 22px;
        vertical-align: middle;
      }

      .${IMMERSIVE_TOGGLE_CLASS}:hover {
        color: #4070ff;
      }

      .${IMMERSIVE_TOGGLE_CLASS} input {
        width: 14px;
        height: 14px;
        margin: 0;
        accent-color: #4070ff;
        cursor: pointer;
      }

      .${IMMERSIVE_SCOPE_CLASS} .${IMMERSIVE_HIDDEN_CLASS} {
        display: none !important;
      }

      .${IMMERSIVE_SCOPE_CLASS} .pb-comment-item {
        padding-top: 4px !important;
        padding-bottom: 4px !important;
      }

      .${IMMERSIVE_SCOPE_CLASS} .comment-content {
        margin-left: 0px !important;
      }

      .${IMMERSIVE_SCOPE_CLASS} .comment-content.no-extra-margin,
      .${IMMERSIVE_SCOPE_CLASS} .comment-content.has-extra-margin {
        margin-top: 0px !important;
      }

      .${IMMERSIVE_SCOPE_CLASS} .${IMMERSIVE_AVATAR_ROW_CLASS} {
        display: flex !important;
        align-items: flex-start !important;
      }

      .${IMMERSIVE_SCOPE_CLASS} .${IMMERSIVE_MINI_AVATAR_CLASS} {
        box-sizing: border-box !important;
        display: inline-flex !important;
        align-items: center;
        justify-content: center;
        flex: 0 0 26px !important;
        width: 26px !important;
        height: 26px !important;
        min-width: 26px !important;
        min-height: 26px !important;
        max-width: 26px !important;
        max-height: 26px !important;
        padding: 0 !important;
        margin: 0 8px 0 0 !important;
        overflow: hidden;
        border-radius: 50%;
        vertical-align: top;
      }

      .${IMMERSIVE_SCOPE_CLASS} .${IMMERSIVE_MINI_AVATAR_CLASS} > *,
      .${IMMERSIVE_SCOPE_CLASS} .${IMMERSIVE_MINI_AVATAR_CLASS} img {
        display: block !important;
        width: 26px !important;
        height: 26px !important;
        min-width: 26px !important;
        min-height: 26px !important;
        max-width: 26px !important;
        max-height: 26px !important;
        border-radius: 50%;
        object-fit: cover;
      }

      .${IMMERSIVE_SCOPE_CLASS} .pb-comment-item + .pb-comment-item {
        margin-top: 12px !important;
        border-top: 1px solid rgba(17, 24, 39, 0.12) !important;
        padding-top: 12px !important;
      }

      .${IMMERSIVE_SCOPE_CLASS} .pb-comment-item .pb-rich-text {
        display: block !important;
        margin: 0 !important;
      }

      .${IMMERSIVE_SCOPE_CLASS} .pb-comment-item .image-card-wrapper {
        display: block !important;
        margin-top: 6px !important;
      }

      .${COMPACT_MODE_CLASS} .pb-comment-item {
        padding: 4px 11px !important;
      }

      .${COMPACT_MODE_CLASS} .pb-lzl-item {
        margin-top: 4px !important;
      }

      .${COMPACT_MODE_CLASS} .pc-pb-comments-desc {
        margin-top: 0 !important;
      }

      .${COMPACT_MODE_CLASS} .show-more-lzl {
        margin-top: 0 !important;
      }

      .${CONTENT_HIDDEN_CLASS} {
        display: none !important;
      }

      .${IMAGE_SCALE_CLASS} .image-card-wrapper {
        width: 50% !important;
      }

      .${IMAGE_PREVIEW_CLASS} {
        position: fixed;
        top: 0;
        left: 0;
        z-index: 2147483646;
        display: none;
        box-sizing: border-box;
        max-width: calc(100vw - 32px);
        max-height: calc(100vh - 32px);
        padding: 8px;
        border: 1px solid #d7dde8;
        border-radius: 8px;
        background: #ffffff;
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.24);
        pointer-events: none;
      }

      .${IMAGE_PREVIEW_CLASS} img {
        display: block;
        max-width: min(520px, calc(100vw - 48px));
        max-height: min(420px, calc(100vh - 48px));
        width: auto;
        height: auto;
        border-radius: 6px;
        object-fit: contain;
      }

      .${REVERSE_BUTTON_CLASS} {
        display: inline-flex !important;
        align-items: center;
        justify-content: center;
        min-width: 0;
        height: 24px;
        margin-left: 4px;
        border: 0;
        border-radius: 4px;
        padding: 0 6px;
        background: transparent;
        color: var(--cos-color-text-tiny);
        cursor: pointer;
        font-size: 14px;
        line-height: 24px;
      }

      .${REVERSE_BUTTON_CLASS}:hover {
        background-color: rgba(64, 112, 255, .10196);
        color: #4070ff;
      }
    `;

    (document.head || document.documentElement).appendChild(style);
  }

  function isCollapsedReplyButton(el) {
    const text = normalizeText(el.textContent);
    return /^展开\s*\d+\s*条回复$/.test(text);
  }

  function getCommentBodyText(comment) {
    const richText = comment.querySelector('.comment-content .pb-rich-text');
    return normalizeText(richText ? richText.textContent : '');
  }

  function shouldHideCommentByContent(comment, rules) {
    if (!settings.hideByContent || rules.length === 0) return false;
    return rules.includes(getCommentBodyText(comment));
  }

  function clearImmersiveDisplayClasses(comment) {
    comment.querySelectorAll(`.${IMMERSIVE_HIDDEN_CLASS}, .${IMMERSIVE_KEEP_CLASS}`).forEach((element) => {
      element.classList.remove(IMMERSIVE_HIDDEN_CLASS, IMMERSIVE_KEEP_CLASS);
    });
  }

  function restoreImmersiveAvatar(comment) {
    const snapshot = avatarMoveSnapshots.get(comment);
    if (!snapshot) return;

    const { avatar, originalParent, originalNextSibling, miniAvatar, row } = snapshot;
    avatar.classList.remove(IMMERSIVE_AVATAR_CLASS);

    if (originalParent) {
      if (originalNextSibling && originalNextSibling.parentElement === originalParent) {
        originalParent.insertBefore(avatar, originalNextSibling);
      } else {
        originalParent.appendChild(avatar);
      }
    }

    if (miniAvatar && miniAvatar.parentElement) {
      miniAvatar.remove();
    }

    if (row) {
      row.classList.remove(IMMERSIVE_AVATAR_ROW_CLASS);
    }

    avatarMoveSnapshots.delete(comment);
  }

  function clearImmersiveComment(comment) {
    restoreImmersiveAvatar(comment);
    clearImmersiveDisplayClasses(comment);
    comment.querySelectorAll(`.${IMMERSIVE_AVATAR_CLASS}, .${IMMERSIVE_MINI_AVATAR_CLASS}, .${IMMERSIVE_AVATAR_ROW_CLASS}`).forEach((element) => {
      element.classList.remove(IMMERSIVE_AVATAR_CLASS, IMMERSIVE_MINI_AVATAR_CLASS, IMMERSIVE_AVATAR_ROW_CLASS);
    });
  }

  function isLikelyAvatarElement(element) {
    const className = String(element.className || '').toLowerCase();
    return (
      /(avatar|portrait|face|head-pic|user-(icon|img|image|photo|avatar))/.test(className) ||
      Boolean(element.querySelector && element.querySelector('img'))
    );
  }

  function findImmersiveAvatar(comment) {
    const explicitAvatar = comment.querySelector(
      '.comment-avatar, .user-avatar, .avatar, .avatar-wrapper, .user-icon, .user-photo, .user-img, .portrait, .face, .head-pic'
    );
    if (explicitAvatar) return explicitAvatar;

    const content = comment.querySelector('.comment-content');
    if (!content) return null;

    for (const child of Array.from(comment.children || [])) {
      if (child === content) break;
      if (isLikelyAvatarElement(child)) return child;
    }

    return null;
  }

  function drawImmersiveMiniAvatar(comment, avatar, richText) {
    const existingSnapshot = avatarMoveSnapshots.get(comment);
    if (existingSnapshot && existingSnapshot.miniAvatar && existingSnapshot.miniAvatar.parentElement) {
      return existingSnapshot.miniAvatar;
    }

    const content = comment.querySelector('.comment-content') || (richText ? richText.parentElement : null);
    const row = content && content.parentElement ? content.parentElement : comment;
    const miniAvatar = document.createElement('span');
    const originalParent = avatar.parentElement;
    const originalNextSibling = avatar.nextSibling;

    miniAvatar.className = IMMERSIVE_MINI_AVATAR_CLASS;
    avatar.classList.add(IMMERSIVE_AVATAR_CLASS);
    row.classList.add(IMMERSIVE_AVATAR_ROW_CLASS);

    if (content && content.parentElement === row) {
      row.insertBefore(miniAvatar, content);
    } else {
      row.insertBefore(miniAvatar, row.children ? row.children[0] || null : null);
    }

    miniAvatar.appendChild(avatar);
    avatarMoveSnapshots.set(comment, { avatar, originalParent, originalNextSibling, miniAvatar, row });

    return miniAvatar;
  }

  function getImmersiveKeepRoots(comment) {
    const roots = [];
    const avatar = findImmersiveAvatar(comment);
    const richText = getCommentRichText(comment) || comment.querySelector('.pb-rich-text');

    if (richText) roots.push(richText);

    comment.querySelectorAll('.image-card-wrapper').forEach((wrapper) => roots.push(wrapper));

    if (avatar) {
      roots.unshift(drawImmersiveMiniAvatar(comment, avatar, richText));
    }

    return Array.from(new Set(roots));
  }

  function applyImmersiveComment(comment) {
    clearImmersiveDisplayClasses(comment);

    const keepRoots = getImmersiveKeepRoots(comment);
    if (keepRoots.length === 0) return;

    keepRoots.forEach((root) => {
      let node = root;
      while (node && node !== comment) {
        node.classList.add(IMMERSIVE_KEEP_CLASS);
        node = node.parentElement;
      }
    });

    function shouldKeepElement(element) {
      return keepRoots.some((root) => element === root || (element.contains && element.contains(root)));
    }

    function markChildren(parent) {
      if (keepRoots.includes(parent)) return;

      Array.from(parent.children || []).forEach((child) => {
        if (shouldKeepElement(child)) {
          child.classList.add(IMMERSIVE_KEEP_CLASS);
          markChildren(child);
          return;
        }

        child.classList.add(IMMERSIVE_HIDDEN_CLASS);
      });
    }

    markChildren(comment);
  }

  function syncImmersiveScope(scope, active) {
    scope.classList.toggle(IMMERSIVE_SCOPE_CLASS, active);

    if (!active) {
      scope.querySelectorAll('.pb-comment-item').forEach(clearImmersiveComment);
      return;
    }

    scope.querySelectorAll('.pb-comment-item').forEach(applyImmersiveComment);
  }

  function findImmersiveScope(tabWrapper) {
    let current = tabWrapper.parentElement;

    while (current && current !== document.body && current !== document.documentElement) {
      if (current.querySelector('.pb-comment-item')) {
        return current;
      }

      current = current.parentElement;
    }

    return tabWrapper.parentElement || tabWrapper;
  }

  function setImmersiveScopeActive(scope, active) {
    scope.setAttribute(IMMERSIVE_STATE_ATTR, active ? '1' : '0');
    syncImmersiveScope(scope, active);
  }

  function isImmersiveScopeActive(scope) {
    return scope.getAttribute(IMMERSIVE_STATE_ATTR) === '1';
  }

  function createImmersiveToggle(tabWrapper, scope) {
    const label = document.createElement('label');
    label.className = IMMERSIVE_TOGGLE_CLASS;
    label.title = '只保留本楼层评论正文';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = isImmersiveScopeActive(scope);
    input.addEventListener('change', () => {
      setImmersiveScopeActive(findImmersiveScope(tabWrapper), input.checked);
    });

    const text = document.createElement('span');
    text.textContent = '沉浸阅读';

    label.append(input, text);
    return label;
  }

  function removeImmersiveReadingControls() {
    document.querySelectorAll(`.${IMMERSIVE_TOGGLE_CLASS}`).forEach((control) => control.remove());
    document.querySelectorAll(`.${IMMERSIVE_SCOPE_CLASS}`).forEach((scope) => {
      scope.setAttribute(IMMERSIVE_STATE_ATTR, '0');
      syncImmersiveScope(scope, false);
    });
  }

  function installImmersiveReadingControls() {
    if (!isTiebaThreadPage() || !settings.showImmersiveReadingToggle) {
      removeImmersiveReadingControls();
      return;
    }

    document.querySelectorAll('.card-tab-wrapper').forEach((tabWrapper) => {
      const scope = findImmersiveScope(tabWrapper);
      let toggle = tabWrapper.querySelector(`.${IMMERSIVE_TOGGLE_CLASS}`);

      if (!toggle) {
        toggle = createImmersiveToggle(tabWrapper, scope);
        tabWrapper.appendChild(toggle);
      }

      const input = toggle.querySelector('input');
      const active = isImmersiveScopeActive(scope);
      if (input) input.checked = active;
      syncImmersiveScope(scope, active);
    });
  }

  function findImageWrapper(target) {
    if (!target || target.nodeType !== 1 || !target.closest) return null;
    return target.closest('.image-card-wrapper');
  }

  function findPreviewTarget(target) {
    const wrapper = findImageWrapper(target);
    if (!wrapper) return null;

    if (target.tagName === 'IMG') return target;

    return wrapper.querySelector('img') || wrapper;
  }

  function getPreviewImageUrl(target) {
    const wrapper = findImageWrapper(target);
    const link = wrapper ? wrapper.querySelector('a[href]') : null;
    const img = target && target.tagName === 'IMG' ? target : wrapper ? wrapper.querySelector('img') : null;
    const href = link ? link.href : '';

    if (/\.(png|jpe?g|gif|webp|bmp)(\?|#|$)/i.test(href)) {
      return href;
    }

    if (!img) return '';

    return (
      img.getAttribute('data-original') ||
      img.getAttribute('data-src') ||
      img.currentSrc ||
      img.src ||
      ''
    );
  }

  function ensureImagePreview() {
    if (previewOverlay && previewImage) return previewOverlay;

    previewOverlay = document.createElement('div');
    previewOverlay.className = IMAGE_PREVIEW_CLASS;

    previewImage = document.createElement('img');
    previewImage.alt = '';
    previewImage.addEventListener('load', () => {
      if (currentPreviewTarget) {
        positionImagePreview(currentPreviewTarget);
      }
    });

    previewOverlay.appendChild(previewImage);
    document.body.appendChild(previewOverlay);

    return previewOverlay;
  }

  function positionImagePreview(target) {
    if (!previewOverlay || !target) return;

    const targetRect = target.getBoundingClientRect();
    const overlayRect = previewOverlay.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const margin = 10;
    const top = targetRect.bottom;

    const centeredLeft = targetRect.left + targetRect.width / 2 - overlayRect.width / 2;
    const left = Math.max(margin, Math.min(centeredLeft, viewportWidth - overlayRect.width - margin));

    previewOverlay.style.left = `${Math.round(left)}px`;
    previewOverlay.style.top = `${Math.round(top)}px`;
  }

  function showImagePreview(target) {
    if (!settings.previewCommentImages || !target) return;

    const url = getPreviewImageUrl(target);
    if (!url) return;

    const overlay = ensureImagePreview();
    currentPreviewWrapper = findImageWrapper(target);
    currentPreviewTarget = target;
    currentPreviewUrl = url;

    if (previewImage.src !== url && previewImage.getAttribute('src') !== url) {
      previewImage.src = url;
      previewImage.setAttribute('src', url);
    }

    overlay.style.display = 'block';
    requestAnimationFrame(() => positionImagePreview(target));
  }

  function hideImagePreview() {
    currentPreviewWrapper = null;
    currentPreviewTarget = null;
    currentPreviewUrl = '';

    if (previewOverlay) {
      previewOverlay.style.display = 'none';
    }
  }

  function installImagePreviewEvents() {
    if (previewEventsInstalled) return;

    previewEventsInstalled = true;

    document.addEventListener(
      'mouseover',
      (event) => {
        const target = findPreviewTarget(event.target);
        if (!target) return;

        const url = getPreviewImageUrl(target);
        if (target === currentPreviewTarget && url === currentPreviewUrl) return;

        showImagePreview(target);
      },
      true
    );

    document.addEventListener(
      'mouseout',
      (event) => {
        const wrapper = findImageWrapper(event.target);
        if (!wrapper || wrapper !== currentPreviewWrapper) return;

        const relatedWrapper = findImageWrapper(event.relatedTarget);
        if (relatedWrapper === currentPreviewWrapper) return;

        hideImagePreview();
      },
      true
    );

    window.addEventListener(
      'scroll',
      () => {
        if (currentPreviewTarget) {
          positionImagePreview(currentPreviewTarget);
        }
      },
      true
    );

    window.addEventListener('resize', () => {
      if (currentPreviewTarget) {
        positionImagePreview(currentPreviewTarget);
      }
    });
  }

  function applyFeatures() {
    const contentRules = normalizeRules(settings.hideContentRules);

    document.documentElement.classList.toggle(HIDE_RIGHT_SIDEBAR_CLASS, settings.hideRightSidebar);
    document.documentElement.classList.toggle(COMPACT_MODE_CLASS, settings.compactMode);
    document.documentElement.classList.toggle(IMAGE_SCALE_CLASS, settings.scaleCommentImages);

    if (!settings.previewCommentImages) {
      hideImagePreview();
    }

    document.querySelectorAll('.lzl-wrapper').forEach((wrapper) => {
      const shouldHide =
        settings.hideLzlPreview &&
        Array.from(wrapper.querySelectorAll('.show-more-lzl')).some(isCollapsedReplyButton);

      wrapper.classList.toggle(HIDDEN_CLASS, shouldHide);
    });

    document.querySelectorAll('.pb-comment-item, .pb-lzl-item').forEach((comment) => {
      comment.classList.toggle(CONTENT_HIDDEN_CLASS, shouldHideCommentByContent(comment, contentRules));
    });

    installReverseButtons();
    installImmersiveReadingControls();
  }

  function scheduleApplyFeatures() {
    if (applyScheduled) return;

    applyScheduled = true;
    requestAnimationFrame(() => {
      applyScheduled = false;
      applyFeatures();
    });
  }

  function createSwitch(featureKey, label, description) {
    const row = document.createElement('label');
    row.className = 'feature-row';

    const text = document.createElement('span');
    text.className = 'feature-text';

    const title = document.createElement('span');
    title.className = 'feature-title';
    title.textContent = label;

    const desc = document.createElement('span');
    desc.className = 'feature-desc';
    desc.textContent = description;

    text.append(title, desc);

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = Boolean(settings[featureKey]);

    const control = document.createElement('span');
    control.className = 'switch';
    control.appendChild(input);
    control.appendChild(document.createElement('span'));

    input.addEventListener('change', () => {
      settings[featureKey] = input.checked;
      saveSettings();
      applyFeatures();
    });

    row.append(text, control);
    return row;
  }

  function addContentRule(value, render) {
    const rule = normalizeText(value);
    if (!rule) return;

    settings.hideContentRules = normalizeRules([...settings.hideContentRules, rule]);
    saveSettings();
    applyFeatures();
    render();
  }

  function removeContentRule(rule, render) {
    settings.hideContentRules = normalizeRules(settings.hideContentRules).filter((item) => item !== rule);
    saveSettings();
    applyFeatures();
    render();
  }

  function createContentRuleSection() {
    const section = document.createElement('section');
    section.className = 'rule-section';

    const head = document.createElement('div');
    head.className = 'rule-head';

    const title = document.createElement('div');
    title.className = 'rule-title';
    title.textContent = '隐藏内容条件';

    const desc = document.createElement('div');
    desc.className = 'rule-desc';
    desc.textContent = '精确匹配评论正文，可添加多个条件。';

    head.append(title, desc);

    const form = document.createElement('form');
    form.className = 'rule-form';

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '例如 3';
    input.maxLength = 80;

    const addButton = document.createElement('button');
    addButton.type = 'submit';
    addButton.textContent = '添加';

    const list = document.createElement('div');
    list.className = 'rule-list';

    function render() {
      const rules = normalizeRules(settings.hideContentRules);
      list.textContent = '';

      if (rules.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'rule-empty';
        empty.textContent = '暂无隐藏条件';
        list.appendChild(empty);
        return;
      }

      rules.forEach((rule) => {
        const item = document.createElement('div');
        item.className = 'rule-item';

        const text = document.createElement('span');
        text.textContent = rule;

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '删除';
        remove.addEventListener('click', () => removeContentRule(rule, render));

        item.append(text, remove);
        list.appendChild(item);
      });
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      addContentRule(input.value, render);
      input.value = '';
      input.focus();
    });

    form.append(input, addButton);
    section.append(head, form, list);
    render();

    return section;
  }

  function createUi() {
    if (document.getElementById(APP_ID)) return;

    const host = document.createElement('div');
    host.id = APP_ID;
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        color-scheme: light;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }

      .dock {
        position: fixed;
        top: 50%;
        right: 0;
        z-index: 2147483647;
        display: flex;
        align-items: flex-start;
        pointer-events: none;
        transform: translateY(-50%);
      }

      .tab {
        pointer-events: auto;
        width: 34px;
        min-height: 92px;
        border: 1px solid #d7dde8;
        border-right: 0;
        border-radius: 10px 0 0 10px;
        background: #ffffff;
        color: #1f2937;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
        cursor: pointer;
        writing-mode: vertical-rl;
        text-orientation: mixed;
        font-size: 13px;
        font-weight: 600;
        line-height: 1;
        letter-spacing: 0;
      }

      .panel {
        pointer-events: auto;
        width: 292px;
        max-height: calc(100vh - 32px);
        margin-right: -292px;
        border: 1px solid #d7dde8;
        border-right: 0;
        border-radius: 12px 0 0 12px;
        background: #ffffff;
        box-shadow: 0 12px 30px rgba(15, 23, 42, 0.18);
        overflow: hidden;
        transform: translateX(0);
        transition: margin-right 160ms ease;
        display: flex;
        flex-direction: column;
      }

      .dock.open .panel {
        margin-right: 0;
      }

      .header {
        display: flex;
        flex: 0 0 auto;
        align-items: center;
        justify-content: space-between;
        padding: 14px 14px 12px;
        border-bottom: 1px solid #edf0f5;
      }

      .title {
        color: #111827;
        font-size: 15px;
        font-weight: 700;
        letter-spacing: 0;
      }

      .close {
        width: 28px;
        height: 28px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: #6b7280;
        cursor: pointer;
        font-size: 20px;
        line-height: 28px;
      }

      .close:hover {
        background: #f3f4f6;
        color: #111827;
      }

      .body {
        display: flex;
        flex: 1 1 auto;
        min-height: 0;
        flex-direction: column;
        gap: 8px;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 10px;
      }

      .body::-webkit-scrollbar {
        width: 8px;
      }

      .body::-webkit-scrollbar-thumb {
        border: 2px solid #ffffff;
        border-radius: 999px;
        background: #cbd5e1;
      }

      .feature-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 10px;
        border-radius: 8px;
        cursor: pointer;
      }

      .feature-row:hover {
        background: #f6f8fb;
      }

      .feature-text {
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 4px;
      }

      .feature-title {
        color: #111827;
        font-size: 14px;
        font-weight: 600;
        letter-spacing: 0;
      }

      .feature-desc {
        color: #6b7280;
        font-size: 12px;
        line-height: 1.45;
        letter-spacing: 0;
      }

      .switch {
        position: relative;
        flex: 0 0 auto;
        width: 42px;
        height: 24px;
      }

      .switch input {
        position: absolute;
        inset: 0;
        margin: 0;
        opacity: 0;
        cursor: pointer;
      }

      .switch span {
        position: absolute;
        inset: 0;
        border-radius: 999px;
        background: #cbd5e1;
        transition: background 140ms ease;
      }

      .switch span::after {
        content: "";
        position: absolute;
        top: 3px;
        left: 3px;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.22);
        transition: transform 140ms ease;
      }

      .switch input:checked + span {
        background: #2563eb;
      }

      .switch input:checked + span::after {
        transform: translateX(18px);
      }

      .rule-section {
        padding: 12px 10px;
        border-top: 1px solid #edf0f5;
      }

      .rule-head {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin-bottom: 10px;
      }

      .rule-title {
        color: #111827;
        font-size: 14px;
        font-weight: 600;
        letter-spacing: 0;
      }

      .rule-desc {
        color: #6b7280;
        font-size: 12px;
        line-height: 1.45;
        letter-spacing: 0;
      }

      .rule-form {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 54px;
        gap: 8px;
        margin-bottom: 10px;
      }

      .rule-form input {
        box-sizing: border-box;
        min-width: 0;
        height: 32px;
        border: 1px solid #d7dde8;
        border-radius: 7px;
        padding: 0 9px;
        color: #111827;
        background: #ffffff;
        font-size: 13px;
        outline: none;
      }

      .rule-form input:focus {
        border-color: #2563eb;
        box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.14);
      }

      .rule-form button,
      .rule-item button {
        border: 0;
        border-radius: 7px;
        background: #2563eb;
        color: #ffffff;
        cursor: pointer;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0;
      }

      .rule-form button:hover {
        background: #1d4ed8;
      }

      .rule-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .rule-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 30px;
        border: 1px solid #edf0f5;
        border-radius: 7px;
        padding: 5px 6px 5px 9px;
        background: #f9fafb;
      }

      .rule-item span {
        min-width: 0;
        overflow: hidden;
        color: #111827;
        font-size: 13px;
        text-overflow: ellipsis;
        white-space: nowrap;
        letter-spacing: 0;
      }

      .rule-item button {
        flex: 0 0 auto;
        height: 24px;
        padding: 0 8px;
        background: #eef2ff;
        color: #2563eb;
      }

      .rule-item button:hover {
        background: #dbeafe;
      }

      .rule-empty {
        color: #9ca3af;
        font-size: 12px;
        line-height: 1.5;
        letter-spacing: 0;
      }

      .footer {
        flex: 0 0 auto;
        padding: 0 14px 14px;
        color: #9ca3af;
        font-size: 12px;
        line-height: 1.45;
        letter-spacing: 0;
      }
    `;

    const dock = document.createElement('div');
    dock.className = `dock${settings.panelOpen ? ' open' : ''}`;

    const tab = document.createElement('button');
    tab.className = 'tab';
    tab.type = 'button';
    tab.textContent = '贴吧助手';

    const panel = document.createElement('section');
    panel.className = 'panel';

    const header = document.createElement('div');
    header.className = 'header';

    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = '贴吧助手';

    const close = document.createElement('button');
    close.className = 'close';
    close.type = 'button';
    close.textContent = '×';
    close.title = '收起';

    const body = document.createElement('div');
    body.className = 'body';
    body.appendChild(
      createSwitch(
        'hideRightSidebar',
        '隐藏右侧边栏',
        '隐藏页面右侧导航栏。'
      )
    );
    body.appendChild(
      createSwitch(
        'showImmersiveReadingToggle',
        '显示沉浸阅读开关',
        '在每个楼层的评论标签栏中显示沉浸阅读开关。'
      )
    );
    body.appendChild(
      createSwitch(
        'compactMode',
        '紧凑模式',
        '压缩评论区上下间距，提升帖子浏览密度。'
      )
    );
    body.appendChild(
      createSwitch(
        'hideLzlPreview',
        '隐藏楼中楼预览',
        '只保留“展开 N 条回复”，默认露出的楼中楼评论会被折叠。'
      )
    );
    body.appendChild(
      createSwitch(
        'hideByContent',
        '按内容隐藏评论',
        '正文精确命中隐藏条件时，整条评论会被隐藏。'
      )
    );
    body.appendChild(
      createSwitch(
        'scaleCommentImages',
        '评论图片缩小 50%',
        '把默认展示的评论图片按 50% 比例显示。'
      )
    );
    body.appendChild(
      createSwitch(
        'previewCommentImages',
        '悬浮预览图片',
        '鼠标移到评论图片上时，在缩略图下方显示预览。'
      )
    );
    body.appendChild(
      createSwitch(
        'showReverseButtons',
        '显示倒观按钮',
        '在每条评论的“回复”后显示单条倒观按钮。'
      )
    );
    body.appendChild(createContentRuleSection());

    const footer = document.createElement('div');
    footer.className = 'footer';
    footer.textContent = '设置会自动保存，刷新页面后仍然生效。';

    function setPanelOpen(open) {
      settings.panelOpen = open;
      saveSettings();
      dock.classList.toggle('open', open);
    }

    tab.addEventListener('click', () => setPanelOpen(!settings.panelOpen));
    close.addEventListener('click', () => setPanelOpen(false));

    header.append(title, close);
    panel.append(header, body, footer);
    dock.append(tab, panel);
    shadow.append(style, dock);
    document.documentElement.appendChild(host);

    ui = { host, dock };
  }

  function start() {
    installPageStyle();
    createUi();
    installImagePreviewEvents();
    applyFeatures();

    if (!observer && document.body) {
      observer = new MutationObserver(scheduleApplyFeatures);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }
  }

  function ready() {
    if (document.body && document.head) {
      start();
      return;
    }

    requestAnimationFrame(ready);
  }

  ready();
})();
