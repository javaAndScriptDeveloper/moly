import { afterEach, describe, expect, it } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'
import { appMenuTemplate } from '../../src/main/app-menu'
import { en } from '../../src/renderer/src/strings/en'
import { es } from '../../src/renderer/src/strings/es'
import { fr } from '../../src/renderer/src/strings/fr'
import { ru } from '../../src/renderer/src/strings/ru'
import { currentLanguage, plural, setLanguage, t, tEnglish } from '../../src/renderer/src/strings/t'
import { uk } from '../../src/renderer/src/strings/uk'
import { AGENT_ONLY_KEYS } from './agent-only-keys'

const stringsOf = (dictionary: object): Record<string, string> => {
  const strings: Record<string, string> = {}
  const visit = (node: object, prefix = ''): void => {
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key
      if (typeof value === 'string') strings[path] = value
      else if (typeof value === 'object' && value !== null) visit(value, path)
    }
  }
  visit(dictionary)
  return strings
}

const copyMatching = (pattern: RegExp, clean = (s: string): string => s): Record<string, string> =>
  Object.fromEntries(
    Object.entries(stringsOf(en)).filter(([, value]) => pattern.test(clean(value)))
  )

const DICTIONARIES = { ru, uk, es, fr }

const PRODUCT_NAMES = ['Claude', 'Codex', 'Grok', 'Linear', 'MCP', 'GitHub']

// Every plural form is held to the English many form: one also reads 21 in Russian and Ukrainian
// and 0 in French, so it cannot drop the count or use a variable, such as a name, only English one shows.
const translatedStrings = (): { key: string; text: string; english: string }[] => {
  const english = stringsOf(en)
  const englishKey = (key: string): string => {
    const many = key.replace(/\.(one|few)$/, '.many')
    return Object.hasOwn(english, many) ? many : key
  }
  return Object.entries(DICTIONARIES).flatMap(([language, dictionary]) =>
    Object.entries(stringsOf(dictionary)).map(([key, text]) => {
      expect(english, `${language} ${key}`).toHaveProperty([englishKey(key)])
      return { key: `${language} ${key}`, text, english: english[englishKey(key)] }
    })
  )
}

const variables = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name).sort()

describe('t', () => {
  it('fills placeholders and throws on a missing var', () => {
    expect(t('errors.notFoundOnPath', { bin: 'claude' })).toBe('claude not found on PATH')
    expect(() => t('errors.notFoundOnPath')).toThrow('bin')
  })

  it('picks the one or many form by count and passes the count with other vars', () => {
    expect(plural('skills.found', 1)).toBe('Found 1 skill')
    expect(plural('skills.found', 0)).toBe('Found 0 skills')
    expect(plural('skills.adopted', 3, { name: 'alpha' })).toBe(
      'alpha is now in the library; 3 copies are managed'
    )
  })
})

describe('language', () => {
  afterEach(() => setLanguage('en'))

  it('shows the chosen language', () => {
    setLanguage('ru')
    expect(currentLanguage()).toBe('ru')
    expect(t('settings.title')).toBe('Настройки')
    expect(tEnglish('settings.title')).toBe('Settings')
    expect(() => t('errors.notFoundOnPath')).toThrow('Missing variable "bin"')
  })

  it('gives every translated string the variables of its English one', () => {
    for (const { key, text, english } of translatedStrings()) {
      expect(variables(text), key).toEqual(variables(english))
    }
  })

  it('keeps every product name of the English string', () => {
    for (const { key, text, english } of translatedStrings()) {
      for (const name of PRODUCT_NAMES.filter((name) =>
        new RegExp(`\\b${name}\\b`).test(english)
      )) {
        expect(text, key).toContain(name)
      }
    }
  })

  it('translates every string a person reads, with every plural form, in each language', () => {
    const agentOnly = new Set<string>(AGENT_ONLY_KEYS)
    const english = Object.keys(stringsOf(en)).filter((key) => !agentOnly.has(key))
    for (const [language, dictionary] of Object.entries(DICTIONARIES)) {
      const hasFew = new Intl.PluralRules(language)
        .resolvedOptions()
        .pluralCategories.includes('few')
      const expected = english.flatMap((key) =>
        hasFew && key.endsWith('.many') ? [key.replace(/many$/, 'few'), key] : [key]
      )
      const translated = stringsOf(dictionary)
      expect(
        expected.filter((key) => !Object.hasOwn(translated, key)),
        language
      ).toEqual([])
    }
  })

  // Russian keeps pull request in Latin script, like the product names; Page Up and Page Down stay
  // as printed on the keyboard.
  it('writes every English phrase in Russian', () => {
    const english = stringsOf(en)
    const names = [...PRODUCT_NAMES, 'Moly', 'Pull request']
    const phrase = (text: string): boolean =>
      /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(
        names.reduce((rest, name) => rest.replaceAll(name, ''), text.replace(/\{\w+\}/g, ''))
      )
    const keyboard = ['shortcuts.keys.pageup', 'shortcuts.keys.pagedown']
    expect(
      Object.entries(stringsOf(ru))
        .filter(([key, text]) => text === english[key] && phrase(text) && !keyboard.includes(key))
        .map(([key]) => key)
    ).toEqual([])
  })

  it('leaves untranslated the strings only agents read', () => {
    for (const [language, dictionary] of Object.entries(DICTIONARIES)) {
      const translated = stringsOf(dictionary)
      expect(
        AGENT_ONLY_KEYS.filter((key) => Object.hasOwn(translated, key)),
        language
      ).toEqual([])
    }
  })
})

describe('appMenuTemplate', () => {
  afterEach(() => setLanguage('en'))

  it('uses translated labels and routes Settings and Changelog to their actions', () => {
    const actions: string[] = []
    const menu = appMenuTemplate(
      {
        softRestart: () => {},
        goBack: () => {},
        safeReload: () => {},
        resetChatTextSize: () => {},
        openSettings: () => actions.push('settings'),
        openChangelog: () => actions.push('changelog'),
        exportDiagnostics: () => {},
        close: () => actions.push('close')
      },
      'mac'
    )
    expect(menu.map((item) => item.role)).toEqual([
      'appMenu',
      undefined,
      'editMenu',
      'viewMenu',
      'windowMenu',
      'help'
    ])
    const appItems = menu.find((item) => item.role === 'appMenu')?.submenu
    const helpItems = menu.find((item) => item.role === 'help')?.submenu
    if (!Array.isArray(appItems) || !Array.isArray(helpItems)) {
      throw new Error('Missing application submenus')
    }
    expect(appItems.some((item) => item.role === 'services')).toBe(true)
    const settings = appItems.find((item) => item.label === t('settings.title'))
    const changelog = helpItems.find((item) => item.label === t('settings.changelog'))
    expect(settings?.accelerator).toBe('CmdOrCtrl+,')
    if (!settings?.click || !changelog?.click) throw new Error('Missing menu actions')
    Reflect.apply(settings.click, undefined, [])
    Reflect.apply(changelog.click, undefined, [])
    expect(actions).toEqual(['settings', 'changelog'])
  })

  it('dispatches Close with CmdOrCtrl+W and the window with CmdOrCtrl+Shift+W', () => {
    const actions: string[] = []
    const menu = appMenuTemplate(
      {
        softRestart: () => {},
        goBack: () => {},
        safeReload: () => {},
        resetChatTextSize: () => {},
        openSettings: () => {},
        openChangelog: () => {},
        exportDiagnostics: () => {},
        close: () => actions.push('close')
      },
      'mac'
    )
    const file = menu.find((item) => item.label === t('menu.file'))?.submenu
    if (!Array.isArray(file)) throw new Error('Missing File submenu')
    const close = file.find((item) => item.id === 'close')
    expect(close?.label).toBe(t('menu.close'))
    expect(close?.accelerator).toBe('CmdOrCtrl+W')
    expect(file.find((item) => item.role === 'close')?.accelerator).toBe('CmdOrCtrl+Shift+W')
    if (!close?.click) throw new Error('Missing Close action')
    Reflect.apply(close.click, undefined, [])
    expect(actions).toEqual(['close'])
  })

  it('builds again in a new language with the same items and actions', () => {
    const actions = {
      softRestart: () => {},
      goBack: () => {},
      safeReload: () => {},
      resetChatTextSize: () => {},
      openSettings: () => {},
      openChangelog: () => {},
      exportDiagnostics: () => {},
      close: () => {}
    }
    const shape = ({ id, role, accelerator, click }: MenuItemConstructorOptions): unknown => ({
      id,
      role,
      accelerator,
      click
    })
    const english = allItems(appMenuTemplate(actions, 'mac'))
    setLanguage('ru')
    const russian = allItems(appMenuTemplate(actions, 'mac'))
    expect(russian.map(shape)).toEqual(english.map(shape))
    expect(russian.find((item) => item.id === 'settings')).toMatchObject({
      label: 'Настройки',
      click: actions.openSettings
    })
    expect(russian.find((item) => item.id === 'soft-restart')?.label).toBe('Мягкий перезапуск')
  })
})

function allItems(menu: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return menu.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? allItems(item.submenu) : [])
  ])
}

describe('worktree terminology', () => {
  it('names worktrees in creation and menus', () => {
    expect(t('newTask.title')).toBe('New worktree')
    expect(t('sidebar.addTask', { project: 'Repo' })).toBe('New worktree in Repo')
  })

  it('keeps Linear tickets distinct from worktrees', () => {
    expect(t('ticketSource.open')).toBe('New worktree from ticket')
    expect(t('tickets.linkedRule', { id: 'ENG-1', url: 'ticket-url' })).toBe(
      'This worktree is linked to Linear ticket ENG-1: ticket-url'
    )
  })

  it('uses task only for background agent activity and orchestrator tasks across all copy', () => {
    const outsideOrchestrator = Object.fromEntries(
      Object.entries(copyMatching(/\btasks?\b/i, (s) => s.replace(/\{\w+\}/g, ''))).filter(
        ([key]) => !/(^|\.)orchestrator/i.test(key)
      )
    )
    expect(outsideOrchestrator).toEqual({
      'status.backgroundTasks.one': '{count} background task running',
      'status.backgroundTasks.many': '{count} background tasks running',
      'chat.toolTitles.accept_task': 'Accepted task',
      'chat.toolTitles.explain_task': 'Explained task',
      'chat.toolTitles.put_aside_task': 'Put aside task',
      'chat.toolTitles.resume_task': 'Resumed task',
      'chat.toolTitles.retry_task': 'Retried task',
      'background.kind.task': 'task',
      'background.tasks': 'Background tasks',
      'background.taskCount.one': '1 task',
      'background.taskCount.many': '{count} tasks',
      'background.stopTasks': 'Stop tasks',
      'chat.tasksStopped.one': 'You stopped 1 background task',
      'chat.tasksStopped.many': 'You stopped {count} background tasks',
      'chat.tasksStoppedByRestart.one': 'Moly restarted and stopped 1 background task',
      'chat.tasksStoppedByRestart.many': 'Moly restarted and stopped {count} background tasks',
      'chat.tasksStoppedByAccountSwitch.one':
        'Moly stopped 1 background task to switch accounts',
      'chat.tasksStoppedByAccountSwitch.many':
        'Moly stopped {count} background tasks to switch accounts',
      'chat.tasksStoppedByUpdate.one': 'Moly stopped 1 background task for an update',
      'chat.tasksStoppedByUpdate.many': 'Moly stopped {count} background tasks for an update',
      'errors.stopTaskFailed': 'Could not stop this task. Try again.',
      'errors.askTaskEnded': 'This task has already ended.',
      'errors.taskOutputUnreadable': 'Could not read this task’s output.',
      'prompts.askBackground':
        'What is the background task “{name}” for, and do you still need it? If not, stop it.',
      'errors.restartBusy':
        'Wait for the current turn, helpers and background tasks to finish, then restart the session.',
      'errors.unknown.planTask': 'The plan has no task {id}',
      'jira.tools.createDescription': en.jira.tools.createDescription,
      'newTask.presetOff.one': '{skills} is off in {space} · Moly turns it on when the task starts',
      'newTask.presetOff.many':
        '{skills} are off in {space} · Moly turns them on when the task starts',
      'settings.machineAutoChoice.one':
        ' · Auto: {count} task · one per core, up to 90% of this machine’s cores',
      'settings.machineAutoChoice.many':
        ' · Auto: {count} tasks · one per core, up to 90% of this machine’s cores',
      'settings.tasksOnThisMac': 'Tasks at the same time on this Mac',
      'settings.tasksOnThisMacHelp':
        'Each orchestrator builds up to its own number of tasks at once; together they never build more than this.'
    })
  })
})

describe('send_message description', () => {
  it('explains the wait for a person, advises wake true, names the wake limit and mentions no account, usage or limit', () => {
    for (const clause of [
      'wake: false waits until a person writes in that session, which can take hours',
      'Use wake: true when the other session should act on the message',
      'a busy session takes it after its current turn',
      'at most {wakes} wakes until a person writes in that session'
    ])
      expect(en.comms.sendDescription).toContain(clause)
    expect(en.comms.sendDescription).not.toMatch(/account|usage|limit|switch|another agent/i)
  })
})

describe('archived session terminology', () => {
  it('reserves previous-session wording for the continuation line across all copy', () => {
    expect(copyMatching(/previous (?:\{agent\} )?sessions?/i)).toEqual({
      'chat.continuedLine': 'Continued from the previous session'
    })
  })
})
