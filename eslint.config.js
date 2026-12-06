import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['dist/**', 'node_modules/**', '.ai-context/**']
  },
  {
    files: ['src/**/*.ts', 'tests/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@dimchansky/meshpost',
              message:
                'Import from granular @dimchansky/meshpost/<subpath> entrypoints instead of the root barrel.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'src/core must remain browser-independent.' },
        { name: 'document', message: 'src/core must remain browser-independent.' },
        { name: 'navigator', message: 'src/core must remain browser-independent.' },
        { name: 'localStorage', message: 'src/core must remain browser-independent.' },
        { name: 'sessionStorage', message: 'src/core must remain browser-independent.' },
        { name: 'location', message: 'src/core must remain browser-independent.' },
        { name: 'fetch', message: 'src/core must remain browser-independent.' },
        { name: 'WebSocket', message: 'src/core must remain browser-independent.' },
        { name: 'RTCPeerConnection', message: 'src/core must remain browser-independent.' },
        { name: 'requestAnimationFrame', message: 'src/core must remain browser-independent.' },
        { name: 'AudioContext', message: 'src/core must remain browser-independent.' },
        { name: 'performance', message: 'src/core must remain browser-independent.' }
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: 'src/core must not import Node built-ins.' },
            { group: ['three', 'three/*'], message: 'src/core must not import Three.js.' },
            {
              group: ['@dimchansky/meshpost', '@dimchansky/meshpost/*'],
              message: 'src/core must not import meshpost.'
            },
            {
              group: ['../render/*', '../hud/*', '../audio/*', '../input/*', '../net/*', '../ui/*'],
              message: 'src/core must not depend on browser adapter layers.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/render/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@dimchansky/meshpost', '@dimchansky/meshpost/*'],
              message: 'src/render must not depend on meshpost.'
            },
            {
              group: ['../net/*', '../ui/*', '../app/*'],
              message: 'src/render must not depend on net, ui, or app layers.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/input/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@dimchansky/meshpost', '@dimchansky/meshpost/*'],
              message: 'src/input must not depend on meshpost.'
            },
            {
              group: ['../app/*', '../ui/*', '../net/*'],
              message: 'src/input must not depend on app, ui, or net layers.'
            }
          ]
        }
      ]
    }
  }
)
