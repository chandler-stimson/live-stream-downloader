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

  /* batch guards shared with index.js (via self, like aFile): the two batch
     drivers (Download Selected and Start Queue Download) must never run at
     the same time, and neither may be re-entered while it is running (#199) */
  hrefs.addEventListener('change', () => {
    const b = Boolean(hrefs.querySelector(':checked'));

    document.getElementById('download-all').disabled = !b;
  });

  /* TO-DO: download with batch() function */
  document.getElementById('download-all').onclick = async () => {
    if (self.downloadAllRunning || self.queueRunning) {
      self.notify('Please wait for the current downloads to finish.');
      return;
    }
    self.downloadAllRunning = true;
    try {
      const checked = [...hrefs.querySelectorAll(':checked')].map(e => e.closest('label'));
      // jobs already waiting in the queue keep their picked locations; they
      // cannot join this batch (their Download button is Start right now)
      const divs = checked.filter(div => !queue.has(div));
      if (!divs.length) {
        self.notify('The selected jobs are already queued; cancel the queue or press Start on them instead.');
        self.downloadAllRunning = false;
        return;
      }
      if (divs.length !== checked.length) {
        self.notify('Queued jobs are skipped; Download Selected only runs unqueued jobs.');
      }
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
      // assign each job the first free name in the picked directory (see
      // helper.freeName): numbering starts at 1 when Strict Batch Numbering
      // is on, or when the name is duplicated among the checked jobs; a name
      // used only once in this batch keeps its plain form when free (#199)
      const strict = document.getElementById('strict-batch-numbering')?.checked;
      const counts = {};
      for (const div of divs) {
        const base = helper.baseName(div);
        counts[base] = (counts[base] || 0) + 1;
      }
      for (const div of divs) {
        helper.freeName(div, filenames, strict || counts[helper.baseName(div)] > 1);
      }

      const finish = () => {
        // never leave this driver registered: a stale next() would fire on
        // every later download (including queue batches) in this window (#199)
        events.after.delete(next);
        delete self.aFile;
        self.downloadAllRunning = false;
        document.getElementById('global-progress').value = 0;
      };
      const next = async () => {
        try {
          let skipped = 0;
          while (divs.length) {
            const div = divs.shift();

            // the Download button, by its stable id: the first submit button
            // in the template is Queue since e0c50c7 swapped their order (#199)
            const button = div.querySelector('[data-id=download]');
            if (!button || button.disabled) {
              // a blocked job can never start; skip it instead of stalling
              // the batch on a click that dispatches nothing (no wrapper either)
              skipped += 1;
              continue;
            }

            self.aFile = await dir.getFileHandle(helper.options(div).suggestedName, {
              create: true
            });
            self.aFile.stat = {
              index: next.total - divs.length,
              total: next.total
            };
            document.getElementById('global-progress').value = self.aFile.stat.index;

            if (skipped) {
              self.notify('Skipped ' + skipped + ' blocked job(s).');
            }
            // one-shot token: only this batch's own click may pass the
            // downloadAllRunning guard in index.js, not a manual press
            self.nextDownloadButton = button;
            button.click();
            delete self.nextDownloadButton;
            return;
          }
          if (skipped) {
            self.notify('Skipped ' + skipped + ' blocked job(s).');
          }
          finish();
        }
        catch (e) {
          finish();
          error(e);
        }
      };
      document.getElementById('global-progress').max = next.total = divs.length;

      events.after.add(next);
      await next();
    }
    catch (e) {
      self.downloadAllRunning = false;
      error(e);
    }
  };
  /* download every queued job one after another, in the order queued (#199); a job's
     own error is reported and does not stop the next one */
  document.getElementById('start-queue').onclick = async () => {
    const button = document.getElementById('start-queue');

    if (self.queueRunning || self.downloadAllRunning) {
      self.notify('Please wait for the current downloads to finish.');
      return;
    }
    if (!queue.size) {
      return;
    }

    self.queueRunning = true;
    button.disabled = true;
    document.body.dataset.mode = 'prepare';

    const total = queue.size;
    const positions = new Map([...queue.keys()].map((div, n) => [div, n + 1]));
    const globalProgress = document.getElementById('global-progress');
    globalProgress.max = total;
    let index = 0;

    try {
      while (queue.size) {
        const [div, record] = queue.entries().next().value;

        queue.delete(div);
        setQueued(div, false);
        // no syncStartQueue() here: with >= 3 jobs left it would re-enable the
        // button mid-run and a second click would run a concurrent batch

        index = positions.get(div) || index + 1;
        // in-flight job number, matching Download Selected (see stat.index
        // above); index - 1 would leave value at 0 for the first job, which
        // the CSS hides (#progress progress[value="0"])
        globalProgress.value = index;
        // consumed by the progress timer and titles in index.js so that every
        // queued job is identifiable in the UI, not just a bare percentage (#199)
        self.queueStat = {index, total};

        try {
          await run(div, record.file, record.button);
          // same value as at job start; keeps the count registered even if a
          // later code path changes the start assignment
          globalProgress.value = index;
        }
        catch (e) {
          // run() reports download errors itself; this guards the escapes
          // (after-callbacks) so one job cannot strand the rest of the queue
          console.warn(e);
          div.classList.remove('done');
          div.classList.add('error');
        }
      }
    }
    finally {
      delete self.queueStat;
      self.queueRunning = false;
      globalProgress.value = 0;
      syncStartQueue();
      // keep the last job's done/error feedback; 'prepare' here only means
      // the loop ran nothing (queue emptied before entry)
      if (document.body.dataset.mode === 'prepare') {
        document.body.dataset.mode = 'ready';
      }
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

