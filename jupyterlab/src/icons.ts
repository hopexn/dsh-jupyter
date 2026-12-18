import { LabIcon } from '@jupyterlab/ui-components';

/** A small notebook + spark mark, drawn in the JupyterLab icon system. */
export const dshIcon = new LabIcon({
  name: 'dsh-jupyterlab:logo',
  svgstr: `<svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M4.5 3.5A1.5 1.5 0 0 0 3 5v14a1.5 1.5 0 0 0 1.5 1.5H14a1.5 1.5 0 0 0 1.5-1.5v-4.2a1 1 0 0 1 2 0V19a3.5 3.5 0 0 1-3.5 3.5H4.5A3.5 3.5 0 0 1 1 19V5a3.5 3.5 0 0 1 3.5-3.5H12a1 1 0 0 1 0 2H4.5Z" fill="currentColor"/>
    <path d="M15.25 2.1a.8.8 0 0 1 .75.55l.8 2.22 2.23.8a.8.8 0 0 1 0 1.5l-2.23.8-.8 2.22a.8.8 0 0 1-1.5 0l-.8-2.22-2.22-.8a.8.8 0 0 1 0-1.5l2.22-.8.8-2.22a.8.8 0 0 1 .75-.55Z" fill="currentColor"/>
    <path d="M7 7.2a.9.9 0 0 1 .9.9v7.8a.9.9 0 0 1-1.8 0V8.1a.9.9 0 0 1 .9-.9Z" fill="currentColor" opacity=".55"/>
  </svg>`
});
