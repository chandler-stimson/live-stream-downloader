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
  const buttons = [...document.querySelectorAll('#hrefs-header button[data-sort]')];
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base'
  });
  const labels = {
    name: 'name',
    extracted: 'original name',
    ext: 'extension',
    size: 'size',
    href: 'link'
  };

  let column = null;
  let direction = 'ascending';
  let scheduled = false;
  let nextOrder = 0;

  for (const div of hrefs.querySelectorAll('.entry')) {
    const order = Number(div.dataset.sortOrder);
    if (Number.isFinite(order)) {
      nextOrder = Math.max(nextOrder, order + 1);
    }
  }

  const orderOf = div => {
    const value = Number(div.dataset.sortOrder);
    if (Number.isFinite(value)) {
      return value;
    }
    const order = nextOrder++;
    div.dataset.sortOrder = order;
    return order;
  };

  const collect = div => {
    const text = id => div.querySelector(`[data-id="${id}"]`)?.textContent.trim() || '';
    const rawSize = div.dataset.size;
    const size = rawSize !== undefined && rawSize !== '' && Number.isFinite(Number(rawSize)) ?
      Number(rawSize) : null;

    return {
      div,
      order: orderOf(div),
      name: text('name'),
      extracted: text('extracted-name'),
      ext: text('ext'),
      size,
      href: text('href')
    };
  };

  const compare = (a, b) => {
    let result = 0;

    if (column === 'size') {
      const knownA = Number.isFinite(a.size);
      const knownB = Number.isFinite(b.size);

      if (knownA && knownB) {
        result = a.size - b.size;
        if (direction === 'descending') {
          result = -result;
        }
      }
      else if (knownA) {
        // unknown sizes remain at the bottom in both directions
        result = -1;
      }
      else if (knownB) {
        result = 1;
      }
    }
    else {
      result = collator.compare(a[column] || '', b[column] || '');
      if (direction === 'descending') {
        result = -result;
      }
    }

    return result || a.order - b.order;
  };

  const reorder = sorted => {
    const focused = document.activeElement;
    const items = [...hrefs.children]
      .filter(child => child.classList.contains('entry'))
      .map(collect);

    if (sorted && column) {
      items.sort(compare);
    }
    else {
      items.sort((a, b) => a.order - b.order);
    }

    const fragment = document.createDocumentFragment();
    for (const item of items) {
      fragment.appendChild(item.div);
    }
    hrefs.appendChild(fragment);

    if (focused && focused.isConnected && document.activeElement !== focused) {
      focused.focus({preventScroll: true});
    }
  };

  const updateHeaders = () => {
    for (const button of buttons) {
      const sort = button.dataset.sort;
      const label = labels[sort] || sort;
      const active = sort === column;

      button.dataset.direction = active ? direction : '';
      button.setAttribute('aria-label', active ? `Sort by ${label}, ${direction}` : `Sort by ${label}`);
      button.title = active ?
        `Sorted by ${label} (${direction}); click to ${
          direction === 'ascending' ? 'reverse the order' : 'restore the original order'
        }` : `Sort by ${label}`;
    }
  };

  const schedule = () => {
    if (scheduled || !column) {
      return;
    }
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (column) {
        reorder(true);
      }
    });
  };

  for (const button of buttons) {
    button.addEventListener('click', () => {
      const next = button.dataset.sort;

      if (column !== next) {
        column = next;
        direction = 'ascending';
      }
      else if (direction === 'ascending') {
        direction = 'descending';
      }
      else {
        column = null;
        direction = 'ascending';
      }

      reorder(Boolean(column));
      updateHeaders();
    });
  }

  hrefs.addEventListener('columnschange', event => {
    const hidden = event.detail?.hidden || [];
    if (column && hidden.includes(column)) {
      column = null;
      direction = 'ascending';
      reorder(false);
      updateHeaders();
    }
  });
  hrefs.addEventListener('entriesupdate', schedule);
  updateHeaders();
}
