import { mkdir, readdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Job } from './types';
import { addAccountVerdicts } from './verdict';
export class Store {
  readonly jobs = new Map<string, Job>();
  private writing = Promise.resolve();
  constructor(readonly dir: string) {}
  async load() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(this.dir)) {
      if (!/^[\w-]+\.json$/.test(name)) continue;
      try {
        const job = JSON.parse(await readFile(join(this.dir, name), 'utf8')) as Job;
        if (!job.id || !Array.isArray(job.results) || name !== `${job.id}.json`) continue;
        if (job.state === 'running' || job.state === 'queued') {
          job.state = 'interrupted';
          job.error = 'The plugin service restarted before this job finished.';
          job.finishedAt = new Date().toISOString();
          for (const r of job.results)
            if (r.state === 'running' || r.state === 'queued') {
              r.state = 'cancelled';
              r.analysis = null;
            }
          await this.save(job);
        }
        addAccountVerdicts(job);
        this.jobs.set(job.id, job);
      } catch {
        /* Ignore damaged files; never replace them with invented results. */
      }
    }
  }
  list() {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  private enqueue<T>(operation: () => Promise<T>) {
    const next = this.writing.then(operation);
    this.writing = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  save(job: Job) {
    const contents = JSON.stringify(job);
    return this.enqueue(() => this.write(job.id, contents));
  }
  private async write(id: string, contents: string) {
    const path = join(this.dir, `${id}.json`);
    const temp = `${path}.tmp`;
    await writeFile(temp, contents, { mode: 0o600 });
    await rename(temp, path);
  }
  update(id: string, edit: (job: Job) => Job) {
    return this.enqueue(async () => {
      const current = this.jobs.get(id);
      if (!current) return;
      const next = edit(current);
      if (current !== next) {
        await this.write(id, JSON.stringify(next));
        this.jobs.set(id, next);
      }
      return next;
    });
  }
  private async removeFile(id: string) {
    try {
      await unlink(join(this.dir, `${id}.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.jobs.delete(id);
  }
  remove(id: string) {
    return this.enqueue(() => this.removeFile(id));
  }
  clear(keepProtected = false) {
    return this.enqueue(async () => {
      for (const [id, job] of this.jobs.entries()) {
        if (keepProtected && job.protected) continue;
        await this.removeFile(id);
      }
    });
  }
  async flush() {
    await this.writing;
  }
}
