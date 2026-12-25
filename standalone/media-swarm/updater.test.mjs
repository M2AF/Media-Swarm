import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {MediaSwarmUpdater, installerLaunch, installerName, newerRelease, newerVersion} from './updater.mjs';

test('newerVersion compares semver triples', () => {
  assert.equal(newerVersion('1.0.1', '1.0.0'), true);
  assert.equal(newerVersion('1.1.0', '1.0.9'), true);
  assert.equal(newerVersion('2.0.0', '1.9.9'), true);
  assert.equal(newerVersion('1.0.0', '1.0.0'), false);
  assert.equal(newerVersion('0.9.9', '1.0.0'), false);
});

test('newerRelease validates tag, asset name, URL prefix, and sha256 digest', () => {
  const sha = 'a'.repeat(64);
  const downloads = 'https://github.com/M2AF/Media-Swarm/releases/download/';
  const good = {
    tag_name: 'v1.1.0',
    assets: [{name: installerName('1.1.0'), size: 12345, digest: `sha256:${sha}`, browser_download_url: `${downloads}v1.1.0/${installerName('1.1.0')}`}]
  };
  assert.deepEqual(newerRelease(good, '1.0.0', downloads), {
    version: '1.1.0',
    url: `${downloads}v1.1.0/${installerName('1.1.0')}`,
    sha256: sha,
    size: 12345
  });
  assert.equal(newerRelease({...good, draft: true}, '1.0.0', downloads), null);
  assert.equal(newerRelease(good, '1.1.0', downloads), null);
  assert.throws(() => newerRelease({
    tag_name: 'v1.1.0',
    assets: [{name: installerName('1.1.0'), size: 12345, digest: `sha256:${sha}`, browser_download_url: 'https://evil.example/a.exe'}]
  }, '1.0.0', downloads));
});

test('installerLaunch uses silent in-place args only for installed copies', () => {
  assert.deepEqual(installerLaunch('C:\\tmp\\setup.exe', 'C:\\Program Files\\Media Swarm\\MediaSwarm.exe', {exists: () => true}), {
    file: 'C:\\tmp\\setup.exe', args: ['--updated', '/S', '--force-run'], installed: true
  });
  assert.deepEqual(installerLaunch('C:\\tmp\\setup.exe', 'C:\\build\\MediaSwarm.exe', {exists: () => false}), {
    file: 'C:\\tmp\\setup.exe', args: [], installed: false
  });
});

test('MediaSwarmUpdater checks, downloads, verifies sha256, and prepares install', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ms-updater-'));
  try {
    const payload = Buffer.from('fake-installer-binary-v1.1.0');
    const sha = createHash('sha256').update(payload).digest('hex');
    const downloads = 'http://127.0.0.1:9999/';
    const updater = new MediaSwarmUpdater({
      version: '1.0.0',
      dir,
      execPath: join(dir, 'MediaSwarm.exe'),
      source: {latest: 'http://127.0.0.1:9999/latest', downloads},
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v1.1.0',
          assets: [{name: installerName('1.1.0'), size: payload.length, digest: `sha256:${sha}`, browser_download_url: `${downloads}${installerName('1.1.0')}`}]
        })
      }),
      fetchFile: async (_url, dest, {onProgress}) => {
        await writeFile(dest, payload);
        onProgress({completed: payload.length});
      }
    });
    await updater.init();
    const checked = await updater.check(true);
    assert.equal(checked.stage, 'available');
    assert.equal(checked.version, '1.1.0');
    const downloaded = await updater.download();
    assert.equal(downloaded.stage, 'ready');
    const launch = await updater.prepare(join(dir, 'MediaSwarm.exe'));
    assert.equal(launch.file, join(dir, installerName('1.1.0')));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
