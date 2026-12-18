import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coreVersions, fetchReleaseFeed, readUpdateFeed, releaseCompatibility } from './releases.mjs';

const release = (version, requirement = '', terms = '') =>
  '<release><version>' + version + '</version><status>published</status>'
  + '<core_compatibility>' + requirement + '</core_compatibility>' + terms + '</release>';

function feed(branches, releases) {
  return readUpdateFeed('<project><short_name>fixture</short_name><project_status>published</project_status>'
    + '<supported_branches>' + branches + '</supported_branches><releases>' + releases.join('')
    + '</releases></project>');
}

test('compatibility combines supported stable branches and ignores prereleases and known insecure releases', () => {
  const core = feed('10.6.,11.3.,11.4.,12.0.', [
    release('10.6.4'), release('11.3.0'), release('11.4.2'), release('12.0.0-rc1'), release('9.5.1'),
  ]);
  const project = feed('4.1.,5.0.,6.0.', [
    release('5.0.2', '^11.4'),
    release('4.1.4', '~10.3 | 11.3, !=11.3.1'),
    release('5.0.1', '^9', '<terms><term><value>Insecure</value></term></terms>'),
    release('3.0.4', '*'),
    release('6.0.0-beta1', '*'),
  ]);
  assert.deepEqual(coreVersions(core), ['10.6.4', '11.3.0', '11.4.2']);
  assert.deepEqual(releaseCompatibility(project, coreVersions(core)), ['11.4.x', '11.3.x', '10.6.x']);
  assert.deepEqual(releaseCompatibility(project, ['9.5.1', '11.3.1', '11.3.2', '12.0.0']), []);
});

test('legacy release tags and escaped comparator constraints are supported', () => {
  const project = feed('8.x-1.', [release('8.x-1.12', '&gt;=10.6.2 &lt;11 || ^11.4')]);
  assert.deepEqual(releaseCompatibility(project, ['10.6.1', '11.3.9']), []);
  assert.deepEqual(releaseCompatibility(project, ['10.6.2', '11.4.1']), ['11.4.x', '10.6.x']);
  assert.throws(() => readUpdateFeed('<!DOCTYPE project><project/>'), /DOCTYPE/);
});

test('HTTP 200 missing histories are empty, while unexpected feeds still fail', async () => {
  const missing = async () => new Response(
    '<?xml version="1.0" encoding="utf-8"?><error>No release history available for preview_disable current.</error>',
  );
  assert.equal(await fetchReleaseFeed(missing, 'preview_disable'), null);
  const missingProject = async () => new Response(
    '<error>No release history was found for the requested project (B4D).</error>',
  );
  assert.equal(await fetchReleaseFeed(missingProject, 'B4D'), null);
  await assert.rejects(fetchReleaseFeed(missingProject, 'another_project'), /Unexpected Drupal release feed/);
  const unexpected = async () => new Response('<error>Maintenance in progress.</error>');
  await assert.rejects(fetchReleaseFeed(unexpected, 'preview_disable'), /Unexpected Drupal release feed/);
});
