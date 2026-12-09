/**
 * Facebook Posting Handlers for Real Chrome Extension
 *
 * Runs purely via chrome.tabs + chrome.scripting.executeScript (NO chrome.debugger),
 * so Chrome never shows the yellow "started debugging this browser" infobar on Facebook.
 * Supports both Vietnamese and English Facebook web UI.
 */

function waitMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForTabComplete(tabId, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') {
      await waitMs(1800); // Allow Facebook React/Lexical hydration
      return tab;
    }
    await waitMs(300);
  }
  return chrome.tabs.get(tabId);
}

/**
 * Find an existing Facebook tab or create one and navigate to targetUrl.
 */
async function openOrReuseFacebookTab(targetUrl, shouldNavigate = true) {
  const fbTabs = await chrome.tabs.query({ url: ['https://*.facebook.com/*'] });
  let tab = fbTabs.find(t => t.active) || fbTabs[0];

  if (!tab) {
    tab = await chrome.tabs.create({ url: targetUrl, active: true });
    return waitForTabComplete(tab.id);
  }

  await chrome.tabs.update(tab.id, { active: true });
  if (shouldNavigate) {
    await chrome.tabs.update(tab.id, { url: targetUrl });
    return waitForTabComplete(tab.id);
  }

  return tab;
}

// ============================================================================
// 1. fb_check_session
// ============================================================================
export async function handleFbCheckSession(params = {}) {
  const openIfMissing = params.open_if_missing !== false;
  const fbTabs = await chrome.tabs.query({ url: ['https://*.facebook.com/*'] });
  let tab = fbTabs.find(t => t.active) || fbTabs[0];

  if (!tab) {
    if (!openIfMissing) {
      return {
        status: 'logged_out',
        warning: 'No Facebook tab is currently open in Chrome.',
      };
    }
    tab = await openOrReuseFacebookTab('https://www.facebook.com/', true);
  } else {
    await chrome.tabs.update(tab.id, { active: true });
  }

  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const url = window.location.href;
      const bodyText = (document.body?.innerText || '').toLowerCase();

      // Check checkpoint / restriction
      if (
        url.includes('/checkpoint') ||
        url.includes('/login/checkpoint') ||
        bodyText.includes('confirm your identity') ||
        bodyText.includes('xác nhận danh tính') ||
        bodyText.includes('tài khoản bị hạn chế') ||
        bodyText.includes("you're temporarily blocked") ||
        bodyText.includes('tạm thời bị chặn')
      ) {
        return {
          status: 'checkpoint',
          error_code: 'FB_CHECKPOINT_OR_RESTRICTED',
          current_url: url,
          warning: 'Facebook security checkpoint or restriction detected on this tab.',
        };
      }

      // Check login form
      const hasLoginForm =
        url.includes('/login') ||
        Boolean(document.querySelector('input[name="email"]')) &&
          Boolean(document.querySelector('input[name="pass"]'));

      if (hasLoginForm) {
        return {
          status: 'logged_out',
          error_code: 'FB_NOT_LOGGED_IN',
          current_url: url,
          warning: 'Facebook is not logged in. Please log in manually in Chrome first.',
        };
      }

      // Try to read account name from profile link / navigation aria-label
      const profileLink =
        document.querySelector('a[href*="/me/"], a[aria-label*="Trang cá nhân"], a[aria-label*="Profile"]') ||
        document.querySelector('div[role="navigation"] a[href^="https://www.facebook.com/"]');
      const accountName =
        profileLink?.getAttribute('aria-label') || profileLink?.textContent?.trim() || undefined;

      return {
        status: 'logged_in',
        account_name: accountName,
        current_url: url,
      };
    },
  });

  return result;
}

// ============================================================================
// 2 & 3. fb_post_profile / fb_post_group (shared composer engine)
// ============================================================================
async function executeComposerPost(tabId, { content, images, firstComment, autoSubmit, mode }) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [{ content, images: images || [], firstComment: firstComment || '', autoSubmit: Boolean(autoSubmit), mode }],
    func: async (cfg) => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const humanPause = (min = 400, max = 950) => wait(min + Math.random() * (max - min));

      function checkSecurityWarnings() {
        const url = window.location.href.toLowerCase();
        const text = (document.body?.innerText || '').toLowerCase();
        if (url.includes('/checkpoint')) return 'Redirected to Facebook checkpoint URL.';
        const patterns = [
          "you're temporarily blocked",
          'we limit how often you can post',
          'goes against our community standards',
          'account restricted',
          'confirm your identity',
          'tạm thời bị chặn',
          'chúng tôi giới hạn tần suất',
          'tiêu chuẩn cộng đồng',
          'tài khoản bị hạn chế',
          'xác nhận danh tính',
        ];
        for (const p of patterns) {
          if (text.includes(p)) return `Facebook warning detected: "${p}". Halting immediately.`;
        }
        return null;
      }

      const preWarn = checkSecurityWarnings();
      if (preWarn) {
        return {
          status: 'checkpoint',
          error_code: 'FB_CHECKPOINT_OR_RESTRICTED',
          images_attached: 0,
          warning: preWarn,
          error: preWarn,
        };
      }

      // Step 1: Find & click composer trigger ("What's on your mind?" / "Bạn đang nghĩ gì?" / "Write something..." / "Bạn viết gì đi...")
      async function findComposerTrigger(timeoutMs = 15000) {
        const start = Date.now();
        const triggerKeywords = [
          "what's on your mind",
          'write something',
          'create a public post',
          'create a post',
          'bạn đang nghĩ gì',
          'bạn viết gì đi',
          'viết gì đó',
          'tạo bài viết công khai',
          'tạo bài viết',
        ];

        while (Date.now() - start < timeoutMs) {
          if (cfg.mode === 'group') {
            const groupBtn = document.querySelector(
              'div[data-pagelet="GroupInlineComposer"] div[role="button"]',
            );
            if (groupBtn) return groupBtn;
          }

          const candidates = document.querySelectorAll(
            'div[data-pagelet*="Composer"] div[role="button"], div[role="region"] div[role="button"], div[role="button"][tabindex="0"]',
          );
          for (const el of candidates) {
            if (el.offsetParent === null) continue;
            const label = (
              el.getAttribute('aria-label') ||
              el.innerText ||
              el.textContent ||
              ''
            )
              .trim()
              .toLowerCase();
            if (triggerKeywords.some(k => label.includes(k))) {
              return el.closest('div[role="button"]') || el;
            }
          }
          await wait(500);
        }
        return null;
      }

      const trigger = await findComposerTrigger(15000);
      if (!trigger) {
        return {
          status: 'error',
          error_code: 'COMPOSER_NOT_FOUND',
          images_attached: 0,
          error:
            'Could not find Facebook post composer button. Make sure you are logged in and have permission to post here.',
        };
      }

      trigger.scrollIntoView({ behavior: 'smooth', block: 'center' });
      await humanPause(300, 600);
      trigger.click();

      // Step 2: Wait for composer dialog & Lexical contenteditable editor
      async function findDialogAndEditor(timeoutMs = 12000) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(
            d => d.offsetParent !== null,
          );
          for (const dialog of dialogs) {
            const editor =
              dialog.querySelector('div[role="textbox"][contenteditable="true"]') ||
              dialog.querySelector('div[contenteditable="true"]');
            if (editor) return { dialog, editor };
          }
          await wait(350);
        }
        return null;
      }

      const found = await findDialogAndEditor(12000);
      if (!found) {
        return {
          status: 'error',
          error_code: 'EDITOR_NOT_OPENED',
          images_attached: 0,
          error: 'Composer dialog or text editor did not open.',
        };
      }

      const { dialog, editor } = found;
      await humanPause(400, 800);

      // Step 3: Enter text into Facebook Lexical editor preserving exact line breaks
      editor.click();
      editor.focus();
      const sel = window.getSelection();
      if (sel && (!sel.anchorNode || !editor.contains(sel.anchorNode))) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      await wait(200);

      const normalizedContent = cfg.content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

      // Primary method: synthetic paste (ClipboardEvent) with text/plain.
      // Facebook's Lexical editor handles PASTE_COMMAND natively and preserves
      // all single/multiple line breaks and characters verbatim.
      const pasteDt = new DataTransfer();
      pasteDt.setData('text/plain', normalizedContent);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: pasteDt,
      });
      editor.dispatchEvent(pasteEvent);
      await wait(250);

      // Fallback if Lexical ignored synthetic paste: insert line-by-line with
      // insertParagraph (Chromium does not support execCommand('insertLineBreak')).
      const editorTextAfterPaste = (editor.innerText || editor.textContent || '')
        .replace(/\u200B/g, '')
        .trim();
      if (editorTextAfterPaste.length === 0) {
        const lines = normalizedContent.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].length > 0) {
            document.execCommand('insertText', false, lines[i]);
          }
          if (i < lines.length - 1) {
            const beforeBreakCount = editor.querySelectorAll('p, br, div').length;
            document.execCommand('insertParagraph', false);
            const afterBreakCount = editor.querySelectorAll('p, br, div').length;
            if (afterBreakCount <= beforeBreakCount) {
              editor.dispatchEvent(
                new InputEvent('beforeinput', {
                  bubbles: true,
                  cancelable: true,
                  inputType: 'insertParagraph',
                }),
              );
            }
          }
          await wait(40 + Math.random() * 60);
        }
        editor.dispatchEvent(new Event('change', { bubbles: true }));
      }

      // Step 4: Attach images if provided
      let imagesAttached = 0;
      if (cfg.images.length > 0) {
        await humanPause(500, 900);

        let fileInput = dialog.querySelector('input[type="file"][accept*="image"]');
        if (!fileInput) {
          // Click Photo/Video icon in composer toolbar to mount the file input
          const photoKeywords = ['photo/video', 'ảnh/video', 'photo', 'ảnh'];
          const btns = Array.from(dialog.querySelectorAll('div[role="button"], button'));
          const photoBtn = btns.find(b => {
            const lbl = (b.getAttribute('aria-label') || b.innerText || '').toLowerCase();
            return photoKeywords.some(k => lbl.includes(k));
          });
          if (photoBtn) {
            photoBtn.click();
            await wait(1000);
          }
          fileInput =
            dialog.querySelector('input[type="file"][accept*="image"]') ||
            document.querySelector('input[type="file"][accept*="image"]');
        }

        if (!fileInput) {
          return {
            status: 'error',
            error_code: 'IMAGE_UPLOAD_INPUT_NOT_FOUND',
            images_attached: 0,
            error: 'Could not locate Facebook image file input inside composer dialog.',
          };
        }

        const dt = new DataTransfer();
        for (const img of cfg.images) {
          const bin = atob(img.base64);
          const bytes = new Uint8Array(bin.length);
          for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
          dt.items.add(new File([bytes], img.name, { type: img.mimeType }));
        }

        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        imagesAttached = cfg.images.length;

        // Give Facebook time to upload image previews
        await wait(Math.min(2500 + cfg.images.length * 1000, 12000));
      }

      // If draft mode (default), stop here for human review!
      if (!cfg.autoSubmit) {
        return {
          status: 'draft_ready',
          images_attached: imagesAttached,
          warning: 'auto_submit is false. Post text and images are filled in Chrome for your review.',
        };
      }

      // Step 5: Find & wait for Submit ("Post" / "Đăng") button to become enabled
      function isSubmitButton(el) {
        const role = el.getAttribute('role');
        const tag = el.tagName.toLowerCase();
        if (role !== 'button' && tag !== 'button') return false;
        const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
        const text = (el.innerText || el.textContent || '').trim().toLowerCase();
        const blacklist = [
          'close', 'đóng', 'add to your post', 'thêm vào bài viết',
          'photo', 'ảnh', 'video', 'feeling', 'cảm xúc', 'tag', 'gắn thẻ',
          'schedule', 'lên lịch', 'settings', 'cài đặt', 'more', 'xem thêm',
        ];
        if (blacklist.some(b => aria.includes(b) || text.includes(b))) return false;
        const exact = ['post', 'đăng', 'đăng bài', 'publish', 'submit'];
        return exact.includes(aria) || exact.includes(text);
      }

      function findSubmitButton() {
        const curDialog = document.querySelector('div[role="dialog"]');
        if (!curDialog) return null;
        const btns = Array.from(curDialog.querySelectorAll('div[role="button"], button'));
        const matched = btns.filter(isSubmitButton);
        return matched.length > 0 ? matched[matched.length - 1] : null;
      }

      const readyStart = Date.now();
      let postBtn = null;
      while (Date.now() - readyStart < 25000) {
        const btn = findSubmitButton();
        if (btn) {
          const disabled = btn.disabled === true || btn.getAttribute('aria-disabled') === 'true';
          const uploading = Boolean(document.querySelector('div[role="dialog"] div[role="progressbar"]'));
          if (!disabled && !uploading) {
            postBtn = btn;
            break;
          }
        }
        await wait(450);
      }

      if (!postBtn) {
        return {
          status: 'error',
          error_code: 'SUBMIT_BUTTON_DISABLED_OR_MISSING',
          images_attached: imagesAttached,
          error: 'Submit Post/Đăng button was not found or remained disabled after waiting 25s.',
        };
      }

      // Step 6: Click Post and verify dialog closes or pending approval appears
      for (let attempt = 0; attempt < 3; attempt++) {
        postBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
        await humanPause(250, 500);
        const rect = postBtn.getBoundingClientRect();
        const evtInit = {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        };
        postBtn.dispatchEvent(new PointerEvent('pointerdown', evtInit));
        postBtn.dispatchEvent(new MouseEvent('mousedown', evtInit));
        postBtn.dispatchEvent(new PointerEvent('pointerup', evtInit));
        postBtn.dispatchEvent(new MouseEvent('mouseup', evtInit));
        postBtn.click();

        for (let s = 0; s < 10; s++) {
          await wait(500);
          const curDialog = document.querySelector('div[role="dialog"]');
          if (!curDialog || curDialog.getAttribute('aria-hidden') === 'true') {
            const postWarn = checkSecurityWarnings();
            if (postWarn) {
              return {
                status: 'checkpoint',
                error_code: 'FB_CHECKPOINT_OR_RESTRICTED',
                images_attached: imagesAttached,
                warning: postWarn,
                error: postWarn,
              };
            }
            const bodyText = (document.body?.innerText || '').toLowerCase();
            if (
              bodyText.includes('pending approval') ||
              bodyText.includes('has been submitted') ||
              bodyText.includes('đang chờ phê duyệt') ||
              bodyText.includes('đã được gửi')
            ) {
              return { status: 'pending_approval', images_attached: imagesAttached };
            }
            return { status: 'published', images_attached: imagesAttached };
          }
        }
        const refreshed = findSubmitButton();
        if (refreshed) postBtn = refreshed;
      }

      return {
        status: 'error',
        error_code: 'SUBMIT_DIALOG_STUCK',
        images_attached: imagesAttached,
        error: 'Clicked Post button but composer dialog stayed open.',
      };
    },
  });

  return result;
}

export async function handleFbPostProfile(params) {
  const targetUrl = params.target_url || 'https://www.facebook.com/me';
  const tab = await openOrReuseFacebookTab(targetUrl, true);
  const res = await executeComposerPost(tab.id, {
    content: params.content,
    images: params.images || [],
    autoSubmit: Boolean(params.auto_submit),
    mode: 'profile',
  });
  return { ...res, target_url: tab.url || targetUrl };
}

export async function handleFbPostGroup(params) {
  const tab = await openOrReuseFacebookTab(params.group_url, true);
  const res = await executeComposerPost(tab.id, {
    content: params.content,
    images: params.images || [],
    firstComment: params.first_comment || '',
    autoSubmit: Boolean(params.auto_submit),
    mode: 'group',
  });
  return { ...res, group_url: params.group_url };
}

// ============================================================================
// 4. fb_post_marketplace
// ============================================================================
export async function handleFbPostMarketplace(params) {
  const targetUrl = params.target_url || 'https://www.facebook.com/marketplace/create/item';
  const tab = await openOrReuseFacebookTab(targetUrl, true);

  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    args: [params],
    func: async (cfg) => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const humanPause = (min = 350, max = 750) => wait(min + Math.random() * (max - min));

      function checkSecurityWarnings() {
        const url = window.location.href.toLowerCase();
        const text = (document.body?.innerText || '').toLowerCase();
        if (url.includes('/checkpoint')) return 'Redirected to Facebook checkpoint URL.';
        if (
          text.includes("you're temporarily blocked") ||
          text.includes('tạm thời bị chặn') ||
          text.includes('account restricted') ||
          text.includes('tài khoản bị hạn chế')
        ) {
          return 'Facebook Marketplace restriction or checkpoint detected.';
        }
        return null;
      }

      const preWarn = checkSecurityWarnings();
      if (preWarn) {
        return {
          status: 'checkpoint',
          error_code: 'FB_CHECKPOINT_OR_RESTRICTED',
          fields_filled: {},
          images_attached: 0,
          warning: preWarn,
          error: preWarn,
        };
      }

      function setNativeValue(el, value) {
        const proto =
          el.tagName === 'TEXTAREA'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(el, String(value));
        } else {
          el.value = String(value);
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      }

      function findInputByLabels(labelVariants, tagName = 'input') {
        const lowerTargets = labelVariants.map(s => s.toLowerCase());
        // 1. Direct aria-label / placeholder match
        const directEls = Array.from(document.querySelectorAll(tagName)).filter(
          el => el.offsetParent !== null && !el.disabled,
        );
        for (const el of directEls) {
          const aria = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || '')
            .trim()
            .toLowerCase();
          if (lowerTargets.some(t => aria === t || aria.startsWith(t))) return el;
        }
        // 2. Floating sibling label walk-up (Facebook Marketplace React pattern)
        const allLabelEls = Array.from(document.querySelectorAll('span, div, label')).filter(
          el => el.offsetParent !== null,
        );
        for (const el of allLabelEls) {
          const directText = Array.from(el.childNodes)
            .filter(n => n.nodeType === 3)
            .map(n => n.textContent.trim())
            .join('')
            .toLowerCase();
          if (lowerTargets.includes(directText)) {
            let cur = el;
            for (let i = 0; i < 6; i++) {
              cur = cur.parentElement;
              if (!cur) break;
              const field = cur.querySelector(tagName);
              if (field && !field.disabled) return field;
            }
          }
        }
        return null;
      }

      async function selectDropdownByLabels(labelVariants, optionKeywords) {
        const lowerTargets = labelVariants.map(s => s.toLowerCase());
        const candidates = Array.from(
          document.querySelectorAll('label[role="combobox"], div[role="combobox"], div[role="button"], label'),
        ).filter(el => el.offsetParent !== null);

        const trigger = candidates.find(el => {
          const txt = (el.getAttribute('aria-label') || el.innerText || '').trim().toLowerCase();
          return lowerTargets.some(t => txt === t || txt.startsWith(t));
        });

        if (!trigger) return false;
        trigger.scrollIntoView({ behavior: 'smooth', block: 'center' });
        trigger.click();
        await wait(700);

        const options = Array.from(
          document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], div[role="dialog"] span'),
        ).filter(el => el.offsetParent !== null);

        const lowerOpts = optionKeywords.map(k => k.toLowerCase());
        const match =
          options.find(o => lowerOpts.includes(o.textContent.trim().toLowerCase())) ||
          options.find(o => lowerOpts.some(k => o.textContent.trim().toLowerCase().includes(k)));

        if (match) {
          match.click();
          await wait(450);
          return true;
        }
        document.body.click();
        await wait(250);
        return false;
      }

      const fieldsFilled = {};
      await wait(1200);

      // 1. Upload product photos
      let imagesAttached = 0;
      if (cfg.images && cfg.images.length > 0) {
        const fileInput = document.querySelector('input[type="file"][accept*="image"]');
        if (fileInput) {
          const dt = new DataTransfer();
          for (const img of cfg.images) {
            const bin = atob(img.base64);
            const bytes = new Uint8Array(bin.length);
            for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
            dt.items.add(new File([bytes], img.name, { type: img.mimeType }));
          }
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('input', { bubbles: true }));
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          imagesAttached = cfg.images.length;
          fieldsFilled.photos = 'filled';
          await wait(Math.min(2000 + cfg.images.length * 700, 10000));
        } else {
          fieldsFilled.photos = 'needs_manual';
        }
      }

      // 2. Title
      const titleEl = findInputByLabels(['Title', 'Tiêu đề'], 'input');
      if (titleEl) {
        setNativeValue(titleEl, cfg.title);
        fieldsFilled.title = 'filled';
      } else {
        fieldsFilled.title = 'needs_manual';
      }
      await humanPause();

      // 3. Price
      const priceEl = findInputByLabels(['Price', 'Giá'], 'input');
      if (priceEl) {
        setNativeValue(priceEl, String(Math.round(cfg.price)));
        fieldsFilled.price = 'filled';
      } else {
        fieldsFilled.price = 'needs_manual';
      }
      await humanPause();

      // 4. Category (optional)
      if (cfg.category) {
        const ok = await selectDropdownByLabels(['Category', 'Hạng mục'], [cfg.category]);
        fieldsFilled.category = ok ? 'filled' : 'needs_manual';
        await humanPause();
      } else {
        fieldsFilled.category = 'skipped';
      }

      // 5. Condition
      const conditionMap = {
        new: ['New', 'Mới'],
        used_like_new: ['Used - Like New', 'Used – Like New', 'Đã qua sử dụng - Như mới'],
        used_good: ['Used - Good', 'Used – Good', 'Đã qua sử dụng - Tốt'],
        used_fair: ['Used - Fair', 'Used – Fair', 'Đã qua sử dụng - Khá'],
      };
      const condKeywords = conditionMap[cfg.condition || 'used_like_new'] || conditionMap.used_like_new;
      const condOk = await selectDropdownByLabels(['Condition', 'Tình trạng'], condKeywords);
      fieldsFilled.condition = condOk ? 'filled' : 'needs_manual';
      await humanPause();

      // 6. Description
      const descEl =
        findInputByLabels(['Description', 'Mô tả'], 'textarea') ||
        document.querySelector('textarea');
      if (descEl) {
        setNativeValue(descEl, cfg.description);
        fieldsFilled.description = 'filled';
      } else {
        fieldsFilled.description = 'needs_manual';
      }
      await humanPause();

      // 7. Location (optional)
      if (cfg.location) {
        const locEl = findInputByLabels(['Location', 'Vị trí'], 'input');
        if (locEl) {
          setNativeValue(locEl, cfg.location);
          await wait(900);
          const firstOption = document.querySelector('[role="option"], [role="listbox"] [role="option"]');
          if (firstOption) firstOption.click();
          fieldsFilled.location = 'filled';
        } else {
          fieldsFilled.location = 'needs_manual';
        }
      } else {
        fieldsFilled.location = 'skipped';
      }

      const needsManual = Object.values(fieldsFilled).some(v => v === 'needs_manual');

      if (!cfg.autoSubmit) {
        return {
          status: needsManual ? 'needs_review' : 'draft_ready',
          fields_filled: fieldsFilled,
          images_attached: imagesAttached,
          warning: needsManual
            ? 'Some Marketplace fields need manual selection (e.g. Category/Condition). Review and click Next/Publish in Chrome.'
            : 'All Marketplace fields and photos are filled in Chrome. Review and click Next/Publish.',
        };
      }

      // Step 8: Click Next -> Publish when auto_submit = true
      function findActionBtn(labels) {
        const btns = Array.from(document.querySelectorAll('div[role="button"], button')).filter(
          el => el.offsetParent !== null,
        );
        return btns.find(b => {
          const disabled = b.disabled === true || b.getAttribute('aria-disabled') === 'true';
          if (disabled) return false;
          const lbl = (b.getAttribute('aria-label') || b.innerText || '').trim().toLowerCase();
          return labels.includes(lbl);
        });
      }

      const nextBtn = findActionBtn(['next', 'tiếp']);
      if (nextBtn) {
        nextBtn.click();
        await wait(2500);
      }

      const publishBtn = findActionBtn(['publish', 'đăng', 'post']);
      if (!publishBtn) {
        return {
          status: 'needs_review',
          error_code: 'MARKETPLACE_FIELDS_INCOMPLETE',
          fields_filled: fieldsFilled,
          images_attached: imagesAttached,
          warning: 'Could not click final Publish button (required field may still need manual input).',
        };
      }

      publishBtn.click();
      await wait(3500);

      const postWarn = checkSecurityWarnings();
      if (postWarn) {
        return {
          status: 'checkpoint',
          error_code: 'FB_CHECKPOINT_OR_RESTRICTED',
          fields_filled: fieldsFilled,
          images_attached: imagesAttached,
          warning: postWarn,
          error: postWarn,
        };
      }

      return {
        status: 'published',
        fields_filled: fieldsFilled,
        images_attached: imagesAttached,
      };
    },
  });

  return { ...result, target_url: tab.url || targetUrl };
}
