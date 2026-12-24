import { afterEach, describe, expect, it } from 'vitest'
import { en, windowsCopy } from '../../src/renderer/src/strings/en'
import { find } from '../../src/renderer/src/strings/english'
import { es } from '../../src/renderer/src/strings/es'
import { windowsEs } from '../../src/renderer/src/strings/es/windows'
import { fr } from '../../src/renderer/src/strings/fr'
import { windowsFr } from '../../src/renderer/src/strings/fr/windows'
import { ru } from '../../src/renderer/src/strings/ru'
import { windowsRu } from '../../src/renderer/src/strings/ru/windows'
import {
  plural,
  setCopyPlatform,
  setLanguage,
  t,
  tAround,
  tEnglish,
  type StringKey
} from '../../src/renderer/src/strings/t'
import { uk } from '../../src/renderer/src/strings/uk'
import { windowsUk } from '../../src/renderer/src/strings/uk/windows'

const MACOS_WORDS =
  /Keychain|keychain|Trash\b|trash\b|Finder|System Settings|System Preferences|\bDock\b|menu bar|\bMacs?\b|macOS|Command, Control or Option|⌘|⌥|⌃|~\/|Library\//

const MAC_KEYCHAIN =
  'raised only by the macOS Keychain store; the Windows store raises errors.secrets'

const MAC_SLEEP =
  'raised only by the Mac sleep switch; Windows changes its lid action through powercfg'

const MAC_INSTALLER =
  'raised only when macOS takes over a release; on Windows Moly starts the installer itself'

// English strings that keep their macOS words on Windows, by key or by group.
const MAC_ONLY: Record<string, string> = {
  'skillBatch.trash': 'the .molylab-trash folder name, the same on both systems',
  'skills.trashFolder': 'the .molylab-trash folder name, the same on both systems',
  'skills.replacedEdited': 'names the .molylab-trash folder, the same on both systems',
  'skillBatch.removeBody': 'its {trash} variable is the .molylab-trash folder name',
  'skills.foreignBody': 'its trash is the .molylab-trash folder, the same on both systems',
  'skills.moveToTrash': 'moves to the .molylab-trash folder, the same on both systems',
  'skills.trashOtherDisk':
    'raised only by the macOS Trash move; Windows holds a deleted pack and raises skills.heldOtherDisk',
  'strict.linkLibrary': 'strict homes are macOS-only',
  'errors.keychain.unsafeName': MAC_KEYCHAIN,
  'errors.keychain.tooLong': MAC_KEYCHAIN,
  'errors.keychain.notVerified': MAC_KEYCHAIN,
  'errors.keychain.timeout': MAC_KEYCHAIN,
  'errors.keychain.writeFailed': MAC_KEYCHAIN,
  'errors.keychain.commandFailed': MAC_KEYCHAIN,
  'errors.keychain.commandFailedWithDetail': MAC_KEYCHAIN,
  'errors.start.unsupportedSystem': 'names macOS as one of the systems Moly runs on',
  'spaceIsolation.strictNotOnWindows': 'says strict mode is built from macOS files',
  'errors.macUserNameUnsafe': MAC_SLEEP,
  'errors.macSleepUnreadable': MAC_SLEEP,
  'errors.macSleepPermissionFailed': MAC_SLEEP,
  'errors.macSleepPermissionUnreadable': MAC_SLEEP,
  'settings.macSleepPermissionPrompt':
    'shown only in macOS’ administrator prompt for the sleep switch',
  'errors.macSleepCommandFailed': MAC_SLEEP,
  'errors.macSleepNotSwitchedOn': MAC_SLEEP,
  'errors.macSleepWatchdogStopped': MAC_SLEEP,
  'errors.macSleepPromptOpen': MAC_SLEEP,
  'settings.lid.mac': 'shown only for Mac sleep; Windows shows the lid action’s own states',
  folderAccess: 'shown only when macOS refuses an agent a protected folder',
  'settings.releaseUpdate.reason.systemRefused': MAC_INSTALLER,
  'settings.releaseUpdate.reason.systemSilent': MAC_INSTALLER,
  'orchestrator.update.packageTimedOut':
    'Moly Lab updates itself on macOS only, signing with codesign'
}

// Read while modules load, before setCopyPlatform runs, so a twin would never show.
const READ_AT_LOAD: StringKey[] = [
  'prompts.continue',
  'prompts.handoff',
  'prompts.askBackground',
  'chat.outputTruncated'
]

const LANGUAGES = {
  ru: {
    strings: ru,
    windows: windowsRu,
    macWords:
      /Keychain|Связк|Системных настройк|Finder|\bMacs?\b|macOS|Command, Control|⌘|~\/|Library\//
  },
  uk: {
    strings: uk,
    windows: windowsUk,
    macWords:
      /Keychain|Зв.язк|системних параметр|Смітник|Finder|\bMacs?\b|macOS|Command, Control|⌘|~\/|Library\//
  },
  es: {
    strings: es,
    windows: windowsEs,
    macWords:
      /Keychain|Llavero|Ajustes del Sistema|Papelera(?! de reciclaje)|Finder|\bMacs?\b|macOS|Command, Control|⌘|~\/|Library\//
  },
  fr: {
    strings: fr,
    windows: windowsFr,
    macWords:
      /Keychain|Trousseau|Réglages Système|Finder|\bMacs?\b|macOS|Commande, Contrôle|⌘|~\/|Library\//
  }
}

function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]]
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leaves(value, prefix === '' ? key : `${prefix}.${key}`)
  )
}

function variables(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort()
}

function macOnly(key: string): boolean {
  return Object.keys(MAC_ONLY).some((entry) => key === entry || key.startsWith(`${entry}.`))
}

// A translation's few form is English's many.
function englishKeyOf(key: string): string {
  return key.endsWith('.few') ? `${key.slice(0, -'few'.length)}many` : key
}

const twins = new Map(leaves(windowsCopy))

afterEach(() => {
  setCopyPlatform('mac')
  setLanguage('en')
})

describe.each([
  ['en', /one (?:task )?per core/, /this machine’s cores/],
  ['ru', /по одной (?:задаче )?на ядро/i, /ядер этого компьютера/],
  ['uk', /по одному (?:завданню )?на ядро/i, /ядер цього комп’ютера/],
  ['es', /una (?:tarea )?por núcleo/, /núcleos de este equipo/],
  ['fr', /une (?:tâche )?par cœur/, /cœurs de cet ordinateur/]
] as const)('Auto copy in %s', (language, perCore, machineCores) => {
  it('explains one task per core up to 90% in all four places on both platforms', () => {
    setLanguage(language)
    const copy = (): string[] => [
      ...[1, 2, 5].map((count) => plural('settings.machineAutoChoice', count)),
      t('orchestrator.pace.autoLine'),
      t('orchestrator.task.waits.slotAuto'),
      t('orchestrator.line.tasksAtOnceAuto')
    ]
    const mac = copy()
    setCopyPlatform('windows')
    expect(copy()).toEqual(mac)
    for (const text of mac) {
      expect(text).toMatch(perCore)
      expect(text).toMatch(machineCores)
      expect(text).toContain(language === 'fr' ? '90 %' : '90%')
    }
  })
})

describe('the Windows twins', () => {
  it('cover every English string that names a macOS thing', () => {
    const missing = leaves(en)
      .filter(([key, text]) => MACOS_WORDS.test(text) && !twins.has(key) && !macOnly(key))
      .map(([key]) => key)
    expect(missing).toEqual([])
  })

  it('name no macOS thing themselves', () => {
    const named = [...twins].filter(([, text]) => MACOS_WORDS.test(text)).map(([key]) => key)
    expect(named).toEqual([])
  })

  it('keep the variables of the English strings they replace', () => {
    for (const [key, twin] of twins) {
      expect({ key, vars: variables(twin) }).toEqual({ key, vars: variables(find(en, key) ?? '') })
    }
  })

  it('twin both forms of a plural', () => {
    const halves = [...twins.keys()].flatMap((key) => {
      const [, base, form] = /^(.*)\.(one|many)$/.exec(key) ?? []
      if (base === undefined) return []
      const other = `${base}.${form === 'one' ? 'many' : 'one'}`
      return twins.has(other) ? [] : [other]
    })
    expect(halves).toEqual([])
  })

  it('leave the macOS-only strings alone, and each of those exists', () => {
    expect([...twins.keys()].filter(macOnly)).toEqual([])
    const keys = leaves(en).map(([key]) => key)
    expect(
      Object.keys(MAC_ONLY).filter(
        (entry) => !keys.some((key) => key === entry || key.startsWith(`${entry}.`))
      )
    ).toEqual([])
  })

  it('skip strings read while modules load', () => {
    expect(READ_AT_LOAD.filter((key) => twins.has(key))).toEqual([])
  })
})

describe.each(Object.entries(LANGUAGES))('the %s Windows twins', (_language, dictionary) => {
  const windows = new Map(leaves(dictionary.windows))
  const translated = leaves(dictionary.strings)

  it('cover every translated string whose English string has a twin', () => {
    const missing = translated
      .filter(([key]) => twins.has(englishKeyOf(key)) && !windows.has(key))
      .map(([key]) => key)
    expect(missing).toEqual([])
  })

  it('cover every translated string that names a macOS thing', () => {
    const missing = translated
      .filter(
        ([key, text]) =>
          dictionary.macWords.test(text) && !twins.has(englishKeyOf(key)) && !macOnly(key)
      )
      .map(([key]) => key)
    expect(missing).toEqual([])
  })

  it('twin only strings with an English twin, keeping their variables', () => {
    for (const [key, twin] of windows) {
      const original = find(dictionary.strings, key) ?? find(en, englishKeyOf(key)) ?? ''
      expect({ key, twinned: twins.has(englishKeyOf(key)) }).toEqual({ key, twinned: true })
      expect({ key, vars: variables(twin) }).toEqual({ key, vars: variables(original) })
    }
  })

  it('name no macOS thing themselves', () => {
    const named = [...windows]
      .filter(([, text]) => dictionary.macWords.test(text))
      .map(([key]) => key)
    expect(named).toEqual([])
  })
})

describe('t on Windows', () => {
  it('shows the twin, falls back to English, and goes back to macOS words on a Mac', () => {
    setCopyPlatform('windows')
    expect(t('storage.showTitle', { kind: 'chats' })).toBe('Show chats in File Explorer')
    expect(t('storage.freed')).toBe(en.storage.freed)
    expect(plural('settings.machineStatus', 4, { cores: 4, memoryGB: 16, busyPct: 10 })).toBe(
      'This PC: 4 cores, 16 GB · now busy 10%'
    )
    expect(tAround('storage.showTitle', ['kind'])).toEqual(['Show ', ' in File Explorer'])
    expect(tEnglish('boardMenu.thisMac')).toBe('This PC')
    setCopyPlatform('mac')
    expect(t('storage.showTitle', { kind: 'chats' })).toBe('Show chats in Finder')
  })

  it('shows the translated twin, and the English twin where a language has none', () => {
    setCopyPlatform('windows')
    setLanguage('ru')
    expect(t('storage.showTitle', { kind: 'чаты' })).toBe('Показать чаты в Проводнике')
    expect(plural('settings.machineStatus', 3, { cores: 3, memoryGB: 8, busyPct: 5 })).toBe(
      'Этот компьютер: 3 ядра, 8 ГБ · сейчас занят на 5%'
    )
    expect(t('errors.start.quit')).toBe('Выйти')
    expect(t('orchestrator.agent.tools.mergePull')).toBe(
      windowsCopy.orchestrator?.agent?.tools?.mergePull
    )
  })

  it('leaves every twinned string as English on a Mac', () => {
    for (const key of twins.keys()) {
      const original = find(en, key) ?? ''
      const vars = Object.fromEntries(variables(original).map((name) => [name, `{${name}}`]))
      expect(t(key as StringKey, vars)).toBe(original)
    }
  })
})
