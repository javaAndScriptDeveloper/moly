import type { Translation } from '../t'

// The French wording of the English Windows twins in `windowsCopy`.
export const windowsFr: Translation<'fr'> = {
  schedules: {
    awake:
      'Les exécutions n’ont lieu que si le PC est éveillé et Moly ouverte. Une exécution manquée entre-temps est sautée.',
    outcome: { missed: 'Sautée : le PC était en veille ou Moly fermée' }
  },
  apps: {
    title: 'Apps sur ce PC',
    enable: 'Autoriser les apps de ce PC à utiliser Moly',
    disabledError: 'Activez l’accès des apps sur ce PC avant de connecter une app.'
  },

  outsideApps: {
    bridgeOpenMoly:
      'Ouvrez Moly sur ce PC et activez les applications connectées dans les réglages, puis réessayez.'
  },
  higgsfield: {
    storageFailed:
      'La connexion à Higgsfield n’a pas pu être enregistrée dans le stockage chiffré de Moly. Reconnectez-vous.'
  },
  skillBackup: {
    description:
      'La bibliothèque est un simple dossier git. Poussez-la vers un dépôt privé qui vous appartient et restaurez-la sur un autre PC.',
    includesDescription:
      'Compétences, sources, étiquettes et préréglages. Pas l’endroit où chaque compétence est activée : cela reste propre à ce PC.'
  },
  skills: {
    activityMoved: 'Déplacée vers ~\\.agents\\skills',
    legacyMoveFailed:
      'Échec du déplacement des copies de compétences Codex vers ~\\.agents\\skills',
    sourceUnknown: 'Lien GitHub, ou dossier ou archive sur ce PC',
    sourceFolder: 'Dossier sur ce PC',
    tidyIntro: {
      one: 'Moly a trié {count} pack selon ce que les agents ont réellement utilisé ces 30 derniers jours. Chaque carte propose une décision ; tout changement peut être annulé, et un pack supprimé va dans la Corbeille quand Moly quitte.',
      many: 'Moly a trié vos {count} packs selon ce que les agents ont réellement utilisé ces 30 derniers jours. Chaque carte propose une décision ; tout changement peut être annulé, et un pack supprimé va dans la Corbeille quand Moly quitte.'
    },
    tidyFreed: 'Anciennes versions du pack {pack} mises à la Corbeille · {size} libérés',
    tidyFreeFailed: 'Impossible de mettre les anciennes versions à la Corbeille.',
    deleteHow: {
      skillssh:
        'Retire ses compétences de ~\\.agents\\skills, les liens vers elles dans ~\\.claude\\skills et son entrée dans le fichier de verrouillage de skills.sh.'
    },
    deleteEffect: {
      one: 'Plus aucun espace ni projet ne reçoit la compétence de ce pack ({count}). Les fichiers vont dans la Corbeille quand Moly quitte : vous pourrez encore les remettre depuis là.',
      many: 'Plus aucun espace ni projet ne reçoit ses {count} compétences. Les fichiers vont dans la Corbeille quand Moly quitte : vous pourrez encore les remettre depuis là.'
    },
    deleteDo: 'Supprimer · {size} à la Corbeille',
    deleteFailed: 'Impossible de déplacer le pack dans le dossier d’attente de Moly.',
    inTrash: '{pack} ira dans la Corbeille quand Moly quitte · {size} libérés',
    putBackNoTrash:
      'Le dossier d’attente de Moly {path} est introuvable : le pack n’a pas pu être remis.',
    putBackEmptied:
      '{path} n’est plus dans le dossier d’attente de Moly : le pack n’a pas pu être remis.',
    deleteStuck:
      'Suppression interrompue : {error} Moly n’a pas pu tout remettre : {rollback} Ce qui n’a pas été remis est dans le dossier d’attente de Moly et ira dans la Corbeille quand Moly quitte.',
    overviewDaysHint: '30 derniers jours · d’après l’historique de Claude sur ce PC',
    libraryIntro:
      'Chaque compétence gérée par Moly se trouve ici une seule fois, dans ~\\molylab\\skills. Activez-la par espace ou par projet.'
  },
  spaceIsolation: {
    configSharedNote: 'Partagés : ils viennent de ~\\.claude et ~\\.codex.'
  },
  spaceAccounts: {
    lead: 'Les sessions de cet espace n’utilisent que ces comptes et démarrent sur celui qui a le plus de marge. Moly refuse les commandes habituelles qui en changent, mais les agents tournent avec votre utilisateur Windows : rien n’empêche donc l’un d’eux de lire les connexions de vos autres espaces.'
  },
  spaceCommits: {
    fromMac: 'Depuis votre PC'
  },
  projectSecrets: {
    lead: 'Les valeurs restent dans le stockage chiffré de Moly. Chaque nouvelle session de ce projet reçoit chacune d’elles comme variable d’environnement portant ce nom. Moly n’affiche jamais une valeur, et les agents n’en reçoivent jamais dans un résultat d’outil.'
  },
  mcp: {
    lead: 'Configurez un serveur une fois, puis activez-le dans les espaces et projets qui l’utilisent. Les secrets restent dans le stockage chiffré de Moly et parviennent aux sessions à leur démarrage.',
    stored: 'Enregistré chiffré',
    checking: 'Vérification du stockage chiffré',
    unread: 'Impossible de lire le stockage chiffré',
    inKeychain: 'enregistré chiffré',
    import: {
      keychain:
        'Les valeurs sont copiées dans le stockage chiffré de Moly. Rien n’est gardé en clair.',
      copied: '{names} : la valeur est copiée dans le stockage chiffré de Moly.'
    }
  },
  shortcuts: {
    help: 'Sélectionnez un raccourci, puis appuyez sur une nouvelle combinaison avec Ctrl ou Alt.',
    invalid:
      'Utilisez une combinaison unique avec Ctrl ou Alt et une touche de caractère, de navigation ou de fonction.'
  },
  settings: {
    tasksOnThisMac: 'Tâches simultanées sur ce PC',
    machineStatus: {
      one: 'Ce PC : {cores} cœur, {memoryGB} Go · occupé à {busyPct} % en ce moment',
      many: 'Ce PC : {cores} cœurs, {memoryGB} Go · occupé à {busyPct} % en ce moment'
    },
    languageSystemMissing:
      'Moly n’existe pas encore dans la langue de votre Windows, l’affichage reste donc en anglais.',
    lid: {
      menuNote:
        'Tant que Moly empêche l’ordinateur de se mettre en veille. Quand le travail se termine, Moly remet votre réglage Windows.',
      sleep: 'Mettre en veille, comme Windows le décide',
      sleepLine: 'Moly ne touche pas aux réglages de Windows.',
      sleepRow: 'Moly ne touche pas aux réglages de Windows.',
      adapterLine:
        'Pendant le travail, l’action de fermeture du capot de Windows sur secteur devient Ne rien faire. Sur batterie, le portable se met quand même en veille.',
      batteryLine: 'Dans un sac fermé, le portable peut chauffer et vider sa batterie.',
      adapterRow: 'Sur batterie, le portable se met quand même en veille.'
    }
  },
  board: {
    firstRunBody:
      'Choisissez un dossier sur votre PC, puis dites à un agent quoi construire. Tout ce qui vous attend s’affiche ici.'
  },
  risk: {
    reasons: {
      elsewhere: 'utilise des fichiers ailleurs sur ce PC'
    }
  },
  boardMenu: {
    thisMac: 'Ce PC'
  },
  idle: {
    removeBody:
      'Supprime de ce PC le dossier et les chats de ce worktree. Son travail est déjà fusionné, rien n’est donc perdu.'
  },
  storage: {
    auto: {
      on: 'Une fois par jour, lorsque le PC est inactif depuis au moins 10 minutes, Moly libère les types cochés ci-dessous dès qu’ils dépassent l’âge choisi. Les sessions actives ne sont jamais touchées.'
    },
    lead: 'Ce que Moly et ses agents gardent sur ce PC.',
    keptByMoly: 'gardés par Moly sur ce PC',
    showTitle: 'Afficher {kind} dans l’Explorateur de fichiers',
    freeAllConfirm:
      'Libérer {size} ? Les conversations et les points de retour vont à la Corbeille, le reste est supprimé.',
    inTrash: 'Dans la Corbeille',
    trashNote: 'Déplacé dans la Corbeille. Videz la Corbeille pour récupérer l’espace.',
    confirm: {
      chats: 'Mettre {size} d’anciennes conversations à la Corbeille ?',
      checkpoints: 'Mettre {size} de points de retour à la Corbeille ?'
    }
  },
  chat: {
    isolationRefused:
      'Refusé : « {title} » touche aux fichiers de connexion tenus à l’écart de cette session'
  },
  orchestrator: {
    task: {
      waits: {
        slotUnlimited: 'Démarre dès que le PC a de la place'
      }
    },
    whereWorkGoes: {
      thisMac: 'Le travail terminé est enregistré dans votre projet sur ce PC.',
      github: 'Le travail terminé attend sur ce PC jusqu’à ce que vous l’envoyiez sur GitHub.',
      explain:
        'Votre projet est le dossier sur ce PC. GitHub en garde une copie en ligne que d’autres peuvent voir.'
    },
    checkingLine: {
      waitsForRoom: 'Attend de la place sur ce PC'
    },
    pace: {
      unlimitedLine:
        'Le plus rapide, et ce qui consomme le plus vite les limites de votre forfait. Ne ralentit que lorsque le PC est occupé ou que sa mémoire est pleine.',
      holdReason: {
        thisMac: 'la limite pour tout le PC',
        memory: 'la mémoire du PC est pleine',
        load: 'le PC est occupé'
      }
    }
  },
  linear: {
    accounts: {
      migrationFailed:
        'Impossible de terminer la migration des connexions Linear enregistrées. Redémarrez Moly.',
      migrationSkipped:
        'Clés Linear enregistrées impossibles à déplacer : {count}. Leurs entrées de serveur ont été conservées. Redémarrez Moly.',
      migrationCleanupFailed:
        'Les connexions Linear ont été migrées, mais certains anciens secrets du stockage chiffré de Moly n’ont pas pu être supprimés.',
      cleanupFailed: 'Impossible de supprimer la clé Linear du stockage chiffré de Moly. Réessayez.'
    },
    tools: {
      keyUnreadable: 'Moly n’a pas pu lire la clé Linear de cet espace dans son stockage chiffré.'
    },
    key: {
      detail:
        'Choisissez un compte Linear sous Comptes dans les réglages de cet espace. Les identifiants restent dans le stockage chiffré de Moly ; les agents accèdent à Linear via Moly.',
      missing: 'Le serveur {server} n’a pas de clé dans le stockage chiffré'
    }
  },
  errors: {
    retiredSecretCleanupFailed:
      'Impossible de retirer du stockage chiffré de Moly un ancien jeton d’intégration. Moly réessaiera au prochain lancement.',
    images: {
      migrationSkipped:
        'Clés Linear enregistrées impossibles à déplacer : {count}. Leurs entrées de serveur ont été conservées. Redémarrez Moly.',
      migrationCleanupFailed:
        'Les connexions Linear ont été migrées, mais certains anciens secrets du stockage chiffré de Moly n’ont pas pu être supprimés.'
    },
    mcp: {
      cleanupFailed:
        'Les réglages MCP ont été enregistrés, mais les identifiants inutilisés n’ont pas pu être retirés du stockage chiffré de Moly',
      rollbackCleanupFailed:
        'Les réglages MCP n’ont pas été enregistrés. Les identifiants existants sont intacts, mais les identifiants préparés n’ont pas pu être retirés du stockage chiffré de Moly',
      migrationFailed:
        'Impossible de déplacer les serveurs MCP dans les Réglages : leurs secrets n’ont pas pu être copiés dans le stockage chiffré de Moly. Rien n’a été modifié. Redémarrez Moly pour réessayer.',
      migrationCleanupFailed:
        'Les serveurs MCP ont été déplacés dans les Réglages, mais certains anciens secrets du stockage chiffré de Moly n’ont pas pu être supprimés. Moly réessaiera au prochain démarrage.',
      secretMissing: 'secret absent du stockage chiffré'
    },
    accountCredentialsRemoveFailed:
      'Impossible de supprimer le fichier d’identifiants de ce compte',
    notificationFailed:
      'Impossible d’afficher une notification. Vérifiez que les notifications de Moly sont activées dans Paramètres Windows › Système › Notifications.',
    keychain: {
      notOwned: 'Le nom du secret doit commencer par molylab:'
    }
  }
}
