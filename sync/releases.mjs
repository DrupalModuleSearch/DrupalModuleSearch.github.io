import { SaxesParser } from 'saxes';
import semver from 'semver';

const stableTag = /^(?:8\.x-)?\d+\.\d+(?:\.\d+)?$/;

export function readUpdateFeed(xml) {
  const project = { releases: [] };
  const stack = [];
  let release;
  const parser = new SaxesParser();
  parser.on('doctype', () => { throw new Error('Unexpected DOCTYPE in Drupal update feed'); });
  parser.on('opentag', ({ name }) => {
    stack.push({ name, text: '' });
    if (stack.map(item => item.name).join('/') === 'project/releases/release') release = { insecure: false };
  });
  const append = text => { if (stack.length) stack.at(-1).text += text; };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const path = stack.map(item => item.name).join('/');
    const { name, text } = stack.pop();
    const value = text.trim();
    if (path === 'project') project.valid = true;
    if (path === 'error') project.error = value;
    if (stack.length === 1 && stack[0].name === 'project') {
      if (['short_name', 'project_status', 'supported_branches'].includes(name)) project[name] = value;
    }
    if (!release) return;
    if (path === 'project/releases/release/terms/term/value' && value === 'Insecure') release.insecure = true;
    if (stack.length === 3 && ['version', 'status', 'core_compatibility'].includes(name)) release[name] = value;
    if (path === 'project/releases/release') {
      project.releases.push(release);
      release = undefined;
    }
  });
  parser.write(xml).close();
  return project;
}

function stableReleases(project) {
  if (project.project_status !== 'published') return [];
  const branches = new Set(project.supported_branches?.split(',').map(branch => branch.trim()).filter(Boolean));
  return project.releases.filter(release => release.status === 'published' && !release.insecure
    && stableTag.test(release.version || '')
    && branches.has(release.version.slice(0, release.version.lastIndexOf('.') + 1)));
}

export function coreVersions(project) {
  return stableReleases(project).map(release => semver.valid(release.version)).filter(Boolean);
}

function compatible(requirement, core) {
  // Composer accepts single pipes and comma-separated AND constraints.
  return requirement.split(/\|\|?/).some(alternative => {
    const text = alternative.trim().replace(/,/g, ' ');
    if (!text || /@|#|\bdev\b/i.test(text)) return false;
    const exclusions = [];
    const range = text
      .replace(/!=\s*(v?\d+(?:\.\d+){0,2})(?=\s|$)/gi, (_, version) => {
        exclusions.push(semver.coerce(version)?.version);
        return '';
      })
      // Composer ~10.3 permits subsequent 10.x minors.
      .replace(/~\s*(\d+)\.(\d+)(?=\s|$)/g, (_, major, minor) => (
        '>=' + major + '.' + minor + '.0 <' + (Number(major) + 1) + '.0.0'
      ))
      .replace(/(^|\s)=?\s*v?(\d+(?:\.\d+)?)(?=\s|$)/g, (match, prefix, version, offset, expression) => {
        if (/^[\s]*-|-$/.test(expression.slice(offset + match.length)) || /-\s*$/.test(expression.slice(0, offset))) return match;
        return prefix + semver.coerce(version).version;
      }).trim();
    return !exclusions.includes(core) && (range || exclusions.length)
      && semver.satisfies(core, range || '*');
  });
}

export function releaseCompatibility(project, versions) {
  const releases = stableReleases(project).filter(release => release.core_compatibility);
  const matching = versions.filter(core => releases.some(release => compatible(release.core_compatibility, core)));
  return [...new Set(semver.rsort(matching).map(core => semver.major(core) + '.' + semver.minor(core) + '.x'))];
}

export async function fetchReleaseFeed(request, name) {
  const url = new URL('https://updates.drupal.org/release-history/' + encodeURIComponent(name) + '/current');
  const response = await request(url, { headers: { accept: 'application/xml, text/xml' } }, [404]);
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  const result = readUpdateFeed(await response.text());
  // Drupal also serves missing histories as an XML error with HTTP 200.
  if (result.error === 'No release history available for ' + name + ' current.' ||
      result.error === 'No release history was found for the requested project (' + name + ').') {
    return null;
  }
  if (!result.valid || result.short_name !== name || !result.project_status) {
    throw new Error('Unexpected Drupal release feed for ' + name);
  }
  return result;
}
