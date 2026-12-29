// Compiles the sample article twice, as it is and with the edit that the
// compile clip types: sample.pdf and sample-edited.pdf. The mock serves the one
// that fits the text on screen, so the preview never shows another document.
//
// Needs pdflatex on the PATH, or the engine named by LATEX.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EDITED_TEX, MAIN_TEX, NOW } from './sample.mjs';
import { HERE } from './tools.mjs';

const dir = mkdtempSync(join(tmpdir(), 'typeward-sample-'));
try {
  for (const [name, tex] of [['sample.pdf', MAIN_TEX], ['sample-edited.pdf', EDITED_TEX]]) {
    writeFileSync(join(dir, 'main.tex'), tex);
    for (let pass = 0; pass < 2; pass++) {
      execFileSync(
        process.env.LATEX ?? 'pdflatex',
        // Latin Modern, because a TeX without the outlines of the default T1
        // fonts sets bitmaps, which look rough at the zoom of the preview.
        ['-interaction=nonstopmode', '-halt-on-error', '-jobname=main', '\\RequirePackage{lmodern}\\input{main.tex}'],
        {
          cwd: dir,
          stdio: ['ignore', 'ignore', 'inherit'],
          env: { ...process.env, SOURCE_DATE_EPOCH: String(NOW / 1000), FORCE_SOURCE_DATE: '1' },
        },
      );
    }
    copyFileSync(join(dir, 'main.pdf'), join(HERE, name));
    console.log('wrote', name);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
