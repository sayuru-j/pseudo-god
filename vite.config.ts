import { defineConfig } from 'vite'
import { execSync } from 'node:child_process'

function gitHash(): string {
  try {
    const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim()
    const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim()
    return dirty ? `${head}-dirty` : head
  } catch {
    return 'unknown'
  }
}

export default defineConfig({
  define: {
    __GIT_HASH__: JSON.stringify(gitHash()),
  },
})
