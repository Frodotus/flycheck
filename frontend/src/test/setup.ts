import { beforeEach } from 'vitest'
import { lang } from '../lib/i18n'

// jsdom reports en-US: the existing suites assert the Finnish UI, so start every test in fi.
// (Direct store set: the choice is not persisted, the i18n tests exercise setLang/detectLang.)
beforeEach(() => lang.set('fi'))
