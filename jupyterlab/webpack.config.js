const path = require('path');

// The DSH primitives package imports simple-icons for external link glyphs.
// This chat surface never renders those glyphs; stub them out to avoid loading
// a multi-megabyte brand-icon bundle.
module.exports = {
  resolve: {
    alias: {
      'simple-icons$': path.resolve(__dirname, 'shims/simple-icons.js')
    }
  }
};
