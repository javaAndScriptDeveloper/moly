# Spanish glossary

Every Spanish string uses these words for Moly's own things, so a word means the same on every
screen. Translate by where a string shows, not word for word; when a term is not here, match how
the nearest string already says it.

## Tone

- Neutral Spanish, plain, short, friendly. Address the person as «tú», never «usted» or «vos».
- Buttons and menu items are infinitives: «Guardar», «Cancelar», «Eliminar».
- Requests in messages are imperatives with tú: «Inténtalo de nuevo», «Abre los ajustes».
- Statuses are short adjectives or participles: «Listo», «En cola», «Detenido».
- Titles and labels in sentence case: «Nueva sesión», not «Nueva Sesión».
- Questions and exclamations open with ¿ and ¡. Ellipsis «…», quotes “…”, dash — as in English.
- Spanish runs longer than English: keep buttons, chips, tabs and sidebar labels as short as the
  English ones; drop articles and filler before going past them.
- Around a {placeholder} whose gender is unknown, avoid el/la, un/una and agreeing adjectives:
  «Se eliminó “{name}”», not «{name} fue eliminado».

## Never translated

Claude, Codex, Grok, Linear, MCP, GitHub, Higgsfield, Moly, Mac, git, gh, CLI, CSS,
iframe, JSON, URL, API, ID, `main`, Frontend (the panel), Hooks, shell, monitor, file names, paths,
commands, keys such as ⌘ or Y/N.

## Moly

«Moly», the app and the character, is feminine everywhere: «Moly está lista», «Moly se reinició»,
«Moly no pudo guardarlo». Words that agree with it take the feminine, even several words away:
«Moly se queda como está instalada», «Moly no se actualiza sola».

## Moly's terms

| English                           | Spanish                       | Notes                                                 |
| --------------------------------- | ----------------------------- | ----------------------------------------------------- |
| space                             | espacio                       | «All spaces» — «Todos los espacios»                   |
| project                           | proyecto                      |                                                       |
| folder                            | carpeta                       |                                                       |
| worktree                          | worktree                      | masculine: «el worktree», «Nuevo worktree»            |
| session                           | sesión                        | only an agent's session, never signing in             |
| archived session                  | sesión archivada              |                                                       |
| chat                              | chat                          |                                                       |
| agent                             | agente                        |                                                       |
| helper                            | ayudante                      | an agent's subagent                                   |
| turn                              | turno                         | «Detén el turno»                                      |
| task (orchestrator)               | tarea                         |                                                       |
| background task                   | tarea en segundo plano        |                                                       |
| goal                              | objetivo                      |                                                       |
| epic                              | épica                         |                                                       |
| ticket                            | ticket                        |                                                       |
| plan / planning                   | plan / planificación          |                                                       |
| planner                           | planificador                  |                                                       |
| orchestrator                      | orquestador                   |                                                       |
| builder                           | constructor                   | the agent session that builds a task                  |
| check (a step a work item passes) | verificación                  |                                                       |
| checker                           | verificador                   | the session that runs a check                         |
| automatic checks (GitHub)         | comprobaciones automáticas    | GitHub CI; never «verificación»                       |
| full run                          | ejecución completa            | of all tests                                          |
| tests                             | pruebas                       |                                                       |
| work item                         | elemento de trabajo           |                                                       |
| remark, finding                   | observación                   | the same thing in Moly                                |
| fix / fixes (step)                | corrección / correcciones     |                                                       |
| re-check                          | nueva verificación            |                                                       |
| Accept                            | «Aceptar»                     | the button; «espera tu “Aceptar”»                     |
| approve                           | aprobar                       |                                                       |
| put aside                         | apartar; apartado             |                                                       |
| resume                            | reanudar                      |                                                       |
| stuck                             | atascado                      |                                                       |
| queued                            | en cola                       |                                                       |
| ready                             | listo                         |                                                       |
| waits                             | espera                        |                                                       |
| Needs you                         | Te necesita                   | board tab and status                                  |
| Idle (board tab)                  | Sin trabajo                   | worktrees where no agent works                        |
| board                             | tablero                       |                                                       |
| sidebar                           | barra lateral                 |                                                       |
| work panel                        | panel de trabajo              |                                                       |
| autopilot                         | piloto automático             | «Full autopilot» — «Piloto automático total»          |
| merge / merged                    | fusionar / fusionado          |                                                       |
| branch                            | rama                          |                                                       |
| commit                            | commit                        | masculine; plural «commits»                           |
| pull request                      | pull request                  | masculine; short form PR                              |
| review / reviewer                 | revisión / revisor            | a person's or a model's review; never a Moly check    |
| conflict, clashes                 | conflicto, choca              |                                                       |
| account                           | cuenta                        |                                                       |
| limit                             | límite                        |                                                       |
| weekly limit                      | límite semanal                |                                                       |
| plan (of an account)              | plan                          | «plan Max»                                            |
| sign in                           | entrar; acceso                | never «iniciar sesión», which reads as a Moly session |
| frozen (account)                  | congelada                     |                                                       |
| switch (accounts)                 | cambiar de cuenta; cambio     |                                                       |
| skill                             | habilidad                     |                                                       |
| library (of skills)               | biblioteca                    |                                                       |
| pack                              | paquete                       |                                                       |
| plugin                            | plugin                        |                                                       |
| preset                            | preajuste                     |                                                       |
| review preset                     | preajuste de verificación     |                                                       |
| own set (of skills)               | conjunto propio               |                                                       |
| source (git, folder)              | origen                        |                                                       |
| copy (of a skill)                 | copia                         |                                                       |
| managed / not managed             | gestionada / no gestionada    |                                                       |
| backup                            | copia de seguridad            |                                                       |
| config                            | configuración                 |                                                       |
| isolation, isolated space         | aislamiento, espacio aislado  |                                                       |
| strict mode                       | modo estricto                 |                                                       |
| permission                        | permiso                       | Allow / Deny — Permitir / Denegar                     |
| permission mode                   | modo de permisos              |                                                       |
| model                             | modelo                        |                                                       |
| effort                            | esfuerzo                      | reasoning effort of a model                           |
| fast mode                         | modo rápido                   |                                                       |
| Codex thread                      | hilo de Codex                 |                                                       |
| context                           | contexto                      | «Contexto al {percent}%»                              |
| compact                           | compactar; compactación       |                                                       |
| handover                          | traspaso                      | a session handing its work to a fresh one             |
| checkpoint                        | punto de control              |                                                       |
| queue (of messages)               | cola                          |                                                       |
| quick replies                     | respuestas rápidas            |                                                       |
| preview                           | vista previa                  |                                                       |
| inspector                         | inspector                     |                                                       |
| storage                           | almacenamiento                |                                                       |
| notifications                     | notificaciones                |                                                       |
| shortcuts                         | atajos                        |                                                       |
| settings / General                | Ajustes / General             | never «Configuración», which is config                |
| Remove                            | Quitar                        | takes out of a list; files may stay                   |
| Delete                            | Eliminar                      | gone for good                                         |
| Forget                            | Olvidar                       |                                                       |
| Archive                           | Archivo; archivar             |                                                       |
| Restore                           | Restaurar                     |                                                       |
| Try again / Retry                 | Reintentar                    | buttons; in messages «Inténtalo de nuevo»             |
| pin (frontend)                    | marca; marcar                 |                                                       |
| self-check (CLI)                  | autocomprobación              |                                                       |
| reset (of a limit)                | reiniciarse; reinicio         |                                                       |
| freeze / unfreeze                 | congelar / descongelar        |                                                       |
| hand off                          | traspasar                     |                                                       |
| backlog                           | backlog                       |                                                       |
| tag                               | etiqueta; etiquetar           |                                                       |
| Keychain / Trash (macOS)          | Llavero / Papelera            | Put back — Devolver                                   |
| Recycle Bin (Windows)             | Papelera de reciclaje         | in `windows.ts`                                       |
| File Explorer (Windows)           | Explorador de archivos        | in `windows.ts`                                       |
| this PC / encrypted store         | este equipo / almacén cifrado | in `windows.ts`                                       |
| Skill Manager                     | Skill Manager                 | the screen's name                                     |
| Cancel                            | Cancelar                      |                                                       |
| Close                             | Cerrar                        |                                                       |

## Plural forms

Every plural node holds one and many, and zero where English has it. Spanish one is only 1, but
every form keeps every variable of the English many form, `{count}` included:
`{ one: '{count} día', many: '{count} días' }`.
