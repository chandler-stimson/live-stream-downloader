/**
    MyGet - A multi-thread downloading library
    Copyright (C) 2014-2022 [Chandler Stimson]

    This program is free software: you can redistribute it and/or modify
    it under the terms of the Mozilla Public License as published by
    the Mozilla Foundation, either version 2 of the License, or (at your
    option) any later version.
    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    Mozilla Public License for more details.
    You should have received a copy of the Mozilla Public License
    along with this program.  If not, see {https://www.mozilla.org/en-US/MPL/}.

    GitHub: https://github.com/chandler-stimson/live-stream-downloader/
    Homepage: https://webextension.org/listing/hls-downloader.html
*/

{
  const hrefs = document.getElementById('hrefs');
  const container = document.getElementById('hrefs-container');
  const header = document.getElementById('hrefs-header');
  const toggle = document.getElementById('columns-toggle');
  const popover = document.getElementById('columns-popover');
  const checkboxes = [...popover.querySelectorAll('input[data-column]')];
  const order = ['name', 'extracted', 'ext', 'size', 'href'];
  // Link is always visible: rows need it and it is the main flexible column.
  const hideable = ['name', 'extracted', 'ext', 'size'];
  const tracks = {
    name: 'min-content',
    extracted: 'min-content',
    ext: 'min-content',
    size: 'min-content',
    href: '1fr'
  };
  const hidden = new Set();

  const savedColumns = () => hideable.filter(key => hidden.has(key));

  const render = () => {
    const list = savedColumns();

    if (list.length) {
      container.dataset.hiddenColumns = list.join(' ');
    }
    else {
      delete container.dataset.hiddenColumns;
    }

    container.style.setProperty('--entry-columns', [
      'min-content',
      ...order.filter(key => hidden.has(key) === false).map(key => tracks[key]),
      'min-content',
      '0'
    ].join(' '));

    for (const checkbox of checkboxes) {
      checkbox.checked = !hidden.has(checkbox.dataset.column);
    }

    hrefs.dispatchEvent(new CustomEvent('columnschange', {
      detail: {
        hidden: list
      }
    }));
    scheduleGutter();
  };

  const save = () => {
    chrome.storage.local.set({
      'hidden-columns': savedColumns()
    }).catch(e => console.warn(e));
  };

  let gutterScheduled = false;
  const updateGutter = () => {
    const gutter = Math.max(0, hrefs.offsetWidth - hrefs.clientWidth);
    header.style.paddingRight = gutter ? gutter + 'px' : '';
    if (popover.matches(':popover-open')) {
      positionPopover();
    }
  };
  const scheduleGutter = () => {
    if (gutterScheduled) {
      return;
    }
    gutterScheduled = true;
    requestAnimationFrame(() => {
      gutterScheduled = false;
      updateGutter();
    });
  };

  for (const checkbox of checkboxes) {
    checkbox.addEventListener('change', () => {
      const key = checkbox.dataset.column;
      if (checkbox.checked) {
        hidden.delete(key);
      }
      else {
        hidden.add(key);
      }
      render();
      save();
    });
  }

  const positionPopover = () => {
    if (!popover.matches(':popover-open')) {
      return;
    }

    const trigger = toggle.getBoundingClientRect();
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const left = Math.max(8, Math.min(trigger.right - width, window.innerWidth - width - 8));
    let top = trigger.bottom + 4;

    if (top + height > window.innerHeight - 8) {
      top = Math.max(8, trigger.top - height - 4);
    }

    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
  };

  popover.addEventListener('toggle', event => {
    const open = event.newState === 'open';
    toggle.setAttribute('aria-expanded', String(open));
    if (open) {
      positionPopover();
      requestAnimationFrame(positionPopover);
    }
  });

  new MutationObserver(scheduleGutter).observe(hrefs, {
    childList: true
  });
  window.addEventListener('resize', () => {
    scheduleGutter();
    positionPopover();
  });
  scheduleGutter();

  chrome.storage.local.get({
    'hidden-columns': []
  }).then(prefs => {
    const stored = Array.isArray(prefs['hidden-columns']) ? prefs['hidden-columns'] : [];
    for (const key of stored) {
      if (hideable.includes(key)) {
        hidden.add(key);
      }
    }
    render();
  }).catch(e => {
    console.warn(e);
    render();
  });
}
