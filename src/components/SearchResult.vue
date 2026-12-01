<script setup>
import { computed } from 'vue';

const { project } = defineProps({ project: { type: Object, required: true } });

const advisoryLabels = {
  covered: 'Security advisories covered',
  'not-covered': 'No advisory coverage',
  revoked: 'Advisory coverage revoked',
};
const advisory = computed(() => Object.hasOwn(advisoryLabels, project.security_coverage)
  ? advisoryLabels[project.security_coverage]
  : '',
);

const excerpt = computed(() => {
  const description = project.description || '';
  return description.length > 240 ? description.slice(0, 240).trimEnd() + '…' : description;
});
</script>

<template>
  <article class="project-row">
    <div class="project-heading">
      <div>
        <h2 class="project-title"><a :href="project.url">{{ project.title }}</a></h2>
        <code class="package-name">{{ project.composer_package || project.project_machine_name }}</code>
      </div>
      <span
        v-if="advisory"
        class="project-badge"
        :class="{ 'project-badge-neutral': project.security_coverage === 'not-covered',
                  'project-badge-revoked': project.security_coverage === 'revoked' }"
      >
        {{ advisory }}
      </span>
    </div>
    <p v-if="excerpt" class="project-description">{{ excerpt }}</p>
    <ul class="project-meta">
      <li v-if="project.type === 'project_theme'">Theme</li>
      <li v-if="project.active_installs > 0">{{ project.active_installs.toLocaleString() }} active installs</li>
      <li v-if="project.maintenance_status">{{ project.maintenance_status }}</li>
      <li v-if="project.development_status">{{ project.development_status }}</li>
      <li v-if="project.author">By {{ project.author }}</li>
    </ul>
    <ul v-if="project.compatibility?.length" class="project-categories" aria-label="Compatible Drupal versions">
      <li v-for="version in project.compatibility" :key="version">Drupal {{ version }}</li>
    </ul>
    <ul v-if="project.ecosystem?.length" class="project-categories" aria-label="Ecosystem">
      <li v-for="name in project.ecosystem" :key="name">{{ name }}</li>
    </ul>
    <ul v-if="project.category?.length" class="project-categories" aria-label="Categories">
      <li v-for="category in project.category" :key="category">{{ category }}</li>
    </ul>
  </article>
</template>
