/**
    MyGet - A multi-thread downloading library
    Copyright (C) 2014-2022 [Chandler Stimson]

    This program is free software: you can redistribute it and/or modify
    it under the terms of the Mozilla Public License as published by
    the Mozilla Foundation, either version 2 of the License, or
    (at your option) any later version.
    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    Mozilla Public License for more details.
    You should have received a copy of the Mozilla Public License
    along with this program.  If not, see {https://www.mozilla.org/en-US/MPL/}.

    GitHub: https://github.com/chandler-stimson/live-stream-downloader/
    Homepage: https://webextension.org/listing/hls-downloader.html
*/

/* global error, helper, events, queue, setQueued, syncStartQueue, run */

{
  const hrefs = document.getElementById('hrefs');
  hrefs.addEventListener('change', () => {
    const b = Boolean(hrefs.querySelector(':checked'));

    document.getElementById('download-all').disabled = !b;
  });

  /* TO-DO: download with batch() function */
  document.getElementById('download-all').onclick = async () => {
    try {
      const divs = [...hrefs.querySelectorAll(':checked')].map(e => e.closest('label'));
      const filenames = new Set();

      const dir = await window.showDirectoryPicker({
        mode: 'readwrite'
      });

      // the file names the directory already holds, so that nothing is overwritten
      for await (const file of dir.values()) {
        if (file.kind === 'file') {
          filenames.add(file.name);
        }
      }
      // number each job after its name, one past the numbers the directory already
      // uses, so a batch numbers strictly 1, 2, 3 ... and overwrites nothing (#199)
      const counters = {};
      const validate = div => {
        const base = helper.options(div).suggestedName;

        counters[base] = counters[base] || 0;
        do {
          counters[base] += 1;
          div.meta.index = counters[base];
        } while (filenames.has(helper.options(div).suggestedName));

        filenames.add(helper.options(div).suggestedName);
      };

      for (const div of divs) {
        validate(div);
      }

      const next = async () => {
        if (divs.length) {
          const div = divs.shift();

          self.aFile = await dir.getFileHandle(helper.options(div).suggestedName, {
            create: true
          });
          self.aFile.stat = {
            index: next.total - divs.length,
            total: next.total
          };
          document.getElementById('global-progress').value = self.aFile.stat.index;

          div.querySelector('[type=submit]').click();
        }
        else {
          delete self.aFile;
          document.getElementById('global-progress').value = 0;
        }
      };
      document.getElementById('global-progress').max = next.total = divs.length;

      events.after.add(next);
      next();
    }
    catch (e) {
      error(e);
    }
  };
  /* download every queued job one after another, in the order queued (#199); a job's
     own error is reported and does not stop the next one */
  document.getElementById('start-queue').onclick = async () => {
    const button = document.getElementById('start-queue');

    button.disabled = true;
    document.body.dataset.mode = 'prepare';

    while (queue.size) {
      const [div, record] = queue.entries().next().value;

      queue.delete(div);
      setQueued(div, false);
      // no syncStartQueue() here: with >= 3 jobs left it would re-enable the
      // button mid-run and a second click would run a concurrent batch

      await run(div, record.file, record.button);
    }

    syncStartQueue();
    // keep the last job's done/error feedback; 'prepare' here only means
    // the loop ran nothing (queue emptied before entry)
    if (document.body.dataset.mode === 'prepare') {
      document.body.dataset.mode = 'ready';
    }
  };
  document.getElementById('select-all').onclick = () => {
    for (const e of hrefs.querySelectorAll('input[type=checkbox]')) {
      e.checked = true;
    }
    hrefs.querySelector('input[type=checkbox]').dispatchEvent(new Event('change', {bubbles: true}));
  };
  document.getElementById('select-none').onclick = () => {
    for (const e of hrefs.querySelectorAll('input[type=checkbox]')) {
      e.checked = false;
    }
    hrefs.querySelector('input[type=checkbox]').dispatchEvent(new Event('change', {bubbles: true}));
  };
  document.getElementById('remove-duplicates').onclick = () => {
    const entries = hrefs.querySelectorAll('.entry');

    const cache = new Set();

    for (const entry of entries) {
      const href = entry.querySelector('[data-id=href]').textContent;

      if (cache.has(href)) {
        entry.remove();
      }
      cache.add(href);
    }
  };
  document.getElementById('keep-hls').onclick = () => {
    const entries = hrefs.querySelectorAll('.entry');

    for (const entry of entries) {
      if (entry?.meta?.ext !== 'm3u8') {
        entry.remove();
      }
    }
    if (!hrefs.querySelector('.entry')) {
      document.body.dataset.mode = 'empty';
    }
  };
}

