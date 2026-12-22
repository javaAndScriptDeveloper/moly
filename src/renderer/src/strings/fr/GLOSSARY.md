# French glossary

Every French string uses these words for Moly's own things, so a word means the same on every
screen. Translate by where a string shows, not word for word; when a term is not here, match how
the nearest string already says it.

## Tone

- Plain, short, friendly French. Address the person as «vous», never «tu».
- Buttons and menu items are infinitives: «Enregistrer», «Annuler», «Supprimer».
- Requests in messages are imperatives with vous: «Réessayez», «Ouvrez les réglages».
- Statuses are short adjectives or participles: «Prêt», «En file», «Arrêté».
- Titles and labels in sentence case: «Nouvelle session», not «Nouvelle Session».
- A narrow no-break space (U+202F) goes before : ? ! ; and inside guillemets: «Erreur : …»,
  «Supprimer ce worktree ?», « {name} ». Write the character itself, not an escape.
- Quotes are guillemets « … »; apostrophe ’; ellipsis …; dash — as in English.
- French runs longer than English: keep buttons, chips, tabs and sidebar labels as short as the
  English ones; drop articles and filler before going past them.
- Around a {placeholder} whose value is unknown, avoid elision and agreement that depend on it
  (le/l’, de/d’, que/qu’, il/elle): write «Le projet {name} a été supprimé» or
  «Supprimé : {name}», not «{name} a été supprimée» or «de {name}».

## Never translated

Claude, Codex, Grok, Linear, MCP, GitHub, Higgsfield, Moly, Mac, git, gh, CLI, CSS,
iframe, JSON, URL, API, ID, `main`, Frontend (the panel), Hooks, shell, monitor, file names, paths,
commands, keys such as ⌘ or Y/N.

## Moly

«Moly», the app and the character, is feminine and is always written «Moly», never «Moly Lab»:
«Moly a redémarré, elle est prête». Participles, adjectives and pronouns that refer to it agree in the
feminine, even several words away: «Moly s’est fermée», «elle ne peut pas», «une mise à jour d’elle-même».

## Moly's terms

| English                           | French                             | Notes                                                     |
| --------------------------------- | ---------------------------------- | --------------------------------------------------------- |
| space                             | espace                             | masculine; «All spaces» — «Tous les espaces»              |
| project                           | projet                             |                                                           |
| folder                            | dossier                            |                                                           |
| worktree                          | worktree                           | masculine: «le worktree», «Nouveau worktree»              |
| session                           | session                            | only an agent's session, never signing in                 |
| archived session                  | session archivée                   |                                                           |
| chat                              | chat; conversation                 | «chat» for the panel, «conversation» for its content      |
| agent                             | agent                              |                                                           |
| helper                            | sous-agent                         | an agent's subagent                                       |
| turn                              | tour                               | «Arrêtez le tour»                                         |
| task (orchestrator)               | tâche                              |                                                           |
| background task                   | tâche en arrière-plan              |                                                           |
| goal                              | objectif                           |                                                           |
| epic                              | epic                               | feminine: «une epic»                                      |
| ticket                            | ticket                             |                                                           |
| plan / planning                   | plan / planification               |                                                           |
| planner                           | planificateur                      |                                                           |
| orchestrator                      | orchestrateur                      |                                                           |
| builder                           | constructeur                       | the agent session that builds a task                      |
| check (a step a work item passes) | vérification                       |                                                           |
| checker                           | vérificateur                       | the session that runs a check                             |
| automatic checks (GitHub)         | contrôles automatiques             | GitHub CI; never «vérification»                           |
| full run                          | exécution complète                 | of all tests                                              |
| tests                             | tests                              |                                                           |
| work item                         | élément de travail                 |                                                           |
| remark, finding                   | remarque                           | the same thing in Moly                                    |
| fix / fixes (step)                | correction / corrections           |                                                           |
| re-check                          | nouvelle vérification              |                                                           |
| Accept                            | « Accepter »                       | the button; «attend votre « Accepter »»                   |
| approve                           | approuver                          |                                                           |
| put aside                         | mettre de côté; mis de côté        |                                                           |
| resume                            | reprendre                          |                                                           |
| stuck                             | bloqué                             |                                                           |
| queued                            | en file d’attente; en file         | «En file» on chips                                        |
| ready                             | prêt                               |                                                           |
| waits                             | attend                             |                                                           |
| Needs you                         | À vous                             | board tab and status; in a sentence «vous attend»         |
| Idle (board tab)                  | Inactifs                           | worktrees where no agent works                            |
| board                             | tableau                            |                                                           |
| sidebar                           | barre latérale                     |                                                           |
| work panel                        | panneau de travail                 |                                                           |
| autopilot                         | pilote automatique                 | «Full autopilot» — «Pilote automatique complet»           |
| merge / merged                    | fusionner / fusionné               |                                                           |
| branch                            | branche                            |                                                           |
| commit                            | commit                             | masculine; plural «commits»                               |
| pull request                      | pull request                       | feminine: «la pull request»; short form PR                |
| review / reviewer                 | revue / relecteur                  | a person's or a model's review; never a Moly check        |
| conflict, clashes                 | conflit, entre en conflit          |                                                           |
| account                           | compte                             |                                                           |
| limit                             | limite                             |                                                           |
| weekly limit                      | limite hebdomadaire                |                                                           |
| plan (of an account)              | forfait                            | «forfait Max»                                             |
| sign in                           | se connecter; connexion            | never «ouvrir une session», which reads as a Moly session |
| frozen (account)                  | gelé                               |                                                           |
| switch (accounts)                 | changer de compte; changement      |                                                           |
| skill                             | compétence                         |                                                           |
| library (of skills)               | bibliothèque                       |                                                           |
| pack                              | pack                               |                                                           |
| plugin                            | plugin                             |                                                           |
| preset                            | préréglage                         |                                                           |
| review preset                     | préréglage de vérification         |                                                           |
| own set (of skills)               | ensemble personnel                 |                                                           |
| source (git, folder)              | source                             |                                                           |
| copy (of a skill)                 | copie                              |                                                           |
| managed / not managed             | gérée / non gérée                  |                                                           |
| backup                            | sauvegarde                         |                                                           |
| config                            | configuration                      |                                                           |
| isolation, isolated space         | isolation, espace isolé            |                                                           |
| strict mode                       | mode strict                        |                                                           |
| permission                        | autorisation                       | Allow / Deny — Autoriser / Refuser                        |
| permission mode                   | mode d’autorisation                |                                                           |
| model                             | modèle                             |                                                           |
| effort                            | effort                             | reasoning effort of a model                               |
| fast mode                         | mode rapide                        |                                                           |
| Codex thread                      | fil Codex                          |                                                           |
| context                           | contexte                           | «Contexte à {percent} %»                                  |
| compact                           | compacter; compactage              |                                                           |
| handover                          | passation                          | a session handing its work to a fresh one                 |
| checkpoint                        | point de contrôle                  |                                                           |
| rewind point                      | point de retour                    |                                                           |
| round (of tests)                  | passe                              | «tour» is an agent's turn                                 |
| steer (a queued prompt)           | orienter                           | send into the running turn                                |
| queue (of messages)               | file d’attente                     |                                                           |
| quick replies                     | réponses rapides                   |                                                           |
| preview                           | aperçu                             |                                                           |
| inspector                         | inspecteur                         |                                                           |
| storage                           | stockage                           |                                                           |
| notifications                     | notifications                      |                                                           |
| shortcuts                         | raccourcis                         |                                                           |
| settings / General                | Réglages / Général                 | never «Configuration», which is config                    |
| Remove                            | Retirer                            | takes out of a list; files may stay                       |
| Delete                            | Supprimer                          | gone for good                                             |
| Forget                            | Oublier                            |                                                           |
| Archive                           | Archives; archiver                 |                                                           |
| Restore                           | Restaurer                          |                                                           |
| Try again / Retry                 | Réessayer                          | buttons; in messages «Réessayez»                          |
| pin (frontend)                    | repère; repérer                    | «Pin 2» — «Repère 2»                                      |
| self-check (CLI)                  | autovérification                   |                                                           |
| reset (of a limit)                | se réinitialiser; réinitialisation |                                                           |
| freeze / unfreeze                 | geler / dégeler                    |                                                           |
| hand off                          | passer la main                     |                                                           |
| backlog                           | backlog                            |                                                           |
| tag                               | étiquette; étiqueter               |                                                           |
| Keychain / Trash (macOS)          | Trousseau / Corbeille              | Put back — Remettre                                       |
| Recycle Bin (Windows)             | Corbeille                          | in `windows.ts`                                           |
| File Explorer (Windows)           | Explorateur de fichiers            | in `windows.ts`                                           |
| this PC / encrypted store         | ce PC / stockage chiffré           | in `windows.ts`                                           |
| Skill Manager                     | Skill Manager                      | the screen's name                                         |
| Cancel                            | Annuler                            |                                                           |
| Close                             | Fermer                             |                                                           |

## Numbers

A space before % and between thousands is a narrow no-break space: «{percent} %».

## Plural forms

Every plural node holds one and many, and zero where English has it. French one covers 0 and 1,
and every form keeps every variable of the English many form, `{count}` included:
`{ one: '{count} jour', many: '{count} jours' }` reads «0 jour», «1 jour», «2 jours».
