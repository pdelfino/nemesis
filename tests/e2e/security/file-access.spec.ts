import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '../_test'
import { fixtureServer, launchNemesis } from './_harness'

/**
 * SECURITY.org T6, the one file exception (#197). A site that takes an upload
 * through the File System Access API reads the file the user handed it, and
 * nothing more: the read works, a write to the same file is refused and leaves
 * it as it was, and the refusal is a line in the log and in the transcript.
 *
 * The handle comes from a real drop at the browser's input layer, because the
 * native picker has no test door; both reach the same permission check.
 */

interface FileAccessWindow {
  readonly __handle?: unknown
  readonly __read: () => Promise<string>
  readonly __write: () => Promise<string>
}

const CONTENT = 'the resume'

test('a page reads a file the user handed it, and cannot write to it', async () => {
  const fixtures = await fixtureServer()
  const nemesis = await launchNemesis()
  const folder = mkdtempSync(join(tmpdir(), 'nemesis-file-access-'))
  const file = join(folder, 'resume.txt')
  writeFileSync(file, CONTENT)
  let stderr = ''
  nemesis.app.process().stderr?.on('data', (chunk: Buffer | string) => {
    stderr += String(chunk)
  })
  try {
    const buffer = await nemesis.openPageBuffer(fixtures.secureUrl('file-access.html'))
    expect(buffer.loadError).toBeNull()

    const cdp = await buffer.page.context().newCDPSession(buffer.page)
    const data = { items: [], files: [file], dragOperationsMask: 1 }
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: 100, y: 100, data } as never)
    }
    await expect
      .poll(() =>
        buffer.page.evaluate(
          () => (globalThis as unknown as FileAccessWindow).__handle !== undefined,
        ),
      )
      .toBe(true)

    expect(
      await buffer.page.evaluate(() => (globalThis as unknown as FileAccessWindow).__read()),
    ).toBe(`read: ${CONTENT}`)

    const wrote = await buffer.page.evaluate(() =>
      (globalThis as unknown as FileAccessWindow).__write(),
    )
    expect(wrote).toMatch(/^refused: /)
    expect(readFileSync(file, 'utf8')).toBe(CONTENT)

    // The refusal names the permission and the origin, and never the path.
    await expect
      .poll(() => stderr)
      .toContain(`permissions: denied fileSystem (check) for ${fixtures.httpsOrigin}`)
    expect(stderr).not.toContain(folder)
    await expect
      .poll(() => nemesis.window.locator('#transcript .cm-line').allTextContents())
      .toContain(
        `Denied fileSystem for ${fixtures.httpsOrigin}: permissions are off by default (SECURITY.org, T6)`,
      )
  } finally {
    rmSync(folder, { recursive: true, force: true })
    await nemesis.close()
    await fixtures.close()
  }
})
