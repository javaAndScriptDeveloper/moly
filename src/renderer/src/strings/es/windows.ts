import type { Translation } from '../t'

// The Spanish wording of the English Windows twins in `windowsCopy`.
export const windowsEs: Translation<'es'> = {
  schedules: {
    awake:
      'Las ejecuciones solo ocurren mientras el PC está despierto y Moly abierta. Una ejecución perdida mientras tanto se salta.',
    outcome: { missed: 'Saltada: el PC estaba en reposo o Moly cerrada' }
  },
  apps: {
    title: 'Apps en este PC',
    enable: 'Permitir que las apps de este PC usen Moly',
    disabledError: 'Activa el acceso de las apps en este PC antes de conectar una app.'
  },

  outsideApps: {
    bridgeOpenMoly:
      'Abre Moly en este PC y activa las aplicaciones conectadas en Ajustes, luego vuelve a intentarlo.'
  },
  higgsfield: {
    storageFailed:
      'No se pudo guardar el acceso a Higgsfield en el almacén cifrado de Moly. Vuelve a entrar.'
  },
  skillBackup: {
    description:
      'La biblioteca es una carpeta git normal. Súbela a un repositorio privado tuyo y restáurala en otro equipo.',
    includesDescription:
      'Habilidades, orígenes, etiquetas y preajustes. No incluye dónde está activa cada habilidad: eso pertenece a este equipo.'
  },
  skills: {
    activityMoved: 'Movida a ~\\.agents\\skills',
    legacyMoveFailed:
      'No se pudieron mover las copias de habilidades de Codex a ~\\.agents\\skills',
    sourceUnknown: 'Enlace de GitHub, o carpeta o archivo comprimido en este equipo',
    sourceFolder: 'Carpeta en este equipo',
    tidyIntro: {
      one: 'Moly ordenó {count} paquete según lo que los agentes usaron de verdad en los últimos 30 días. Cada tarjeta trae una decisión sugerida; todo cambio se puede deshacer, y un paquete que elimines va a la Papelera de reciclaje al salir de Moly.',
      many: 'Moly ordenó tus {count} paquetes según lo que los agentes usaron de verdad en los últimos 30 días. Cada tarjeta trae una decisión sugerida; todo cambio se puede deshacer, y un paquete que elimines va a la Papelera de reciclaje al salir de Moly.'
    },
    tidyFreed: 'Versiones antiguas de {pack} movidas a la Papelera de reciclaje · {size} liberados',
    tidyFreeFailed: 'No se pudieron mover las versiones antiguas a la Papelera de reciclaje.',
    deleteHow: {
      skillssh:
        'Quita sus habilidades de ~\\.agents\\skills, sus enlaces en ~\\.claude\\skills y su entrada en el archivo de bloqueo de skills.sh.'
    },
    deleteEffect: {
      one: 'Ningún espacio ni proyecto volverá a recibir la habilidad de este paquete ({count}). Los archivos van a la Papelera de reciclaje al salir de Moly, así que aún puedes devolverlos desde ahí.',
      many: 'Ningún espacio ni proyecto volverá a recibir sus {count} habilidades. Los archivos van a la Papelera de reciclaje al salir de Moly, así que aún puedes devolverlos desde ahí.'
    },
    deleteDo: 'Eliminar · {size} a la Papelera de reciclaje',
    deleteFailed: 'No se pudo mover el paquete a la carpeta de espera de Moly.',
    inTrash: '{pack} irá a la Papelera de reciclaje al salir de Moly · {size} liberados',
    putBackNoTrash:
      'Falta la carpeta de espera de Moly {path}, así que no se pudo devolver el paquete.',
    putBackEmptied:
      '{path} ya no está en la carpeta de espera de Moly, así que no se pudo devolver el paquete.',
    deleteStuck:
      'La eliminación se detuvo: {error} Moly no pudo devolver todo: {rollback} Lo que no volvió está en la carpeta de espera de Moly e irá a la Papelera de reciclaje al salir de Moly.',
    overviewDaysHint: 'últimos 30 días · del historial de Claude en este equipo',
    libraryIntro:
      'Cada habilidad que gestiona Moly vive aquí una sola vez, en ~\\molylab\\skills. Actívala por espacio o proyecto.'
  },
  spaceIsolation: {
    configSharedNote: 'Compartidos: vienen de ~\\.claude y ~\\.codex.'
  },
  spaceAccounts: {
    lead: 'Las sesiones de este espacio usan solo estas cuentas y empiezan en la que más margen tiene. Moly rechaza los comandos habituales que las cambian, pero los agentes se ejecutan con tu usuario de Windows, así que no puede impedir que uno lea los accesos de tus otros espacios.'
  },
  spaceCommits: {
    fromMac: 'Desde tu equipo'
  },
  projectSecrets: {
    lead: 'Los valores se quedan en el almacén cifrado de Moly. Cada sesión nueva de este proyecto recibe cada uno como variable de entorno con ese nombre. Moly nunca muestra un valor, y a los agentes nunca se les da uno en el resultado de una herramienta.'
  },
  mcp: {
    lead: 'Configura un servidor una vez y actívalo en los espacios y proyectos que lo usan. Los secretos se quedan en el almacén cifrado de Moly y llegan a las sesiones al iniciarse.',
    stored: 'Guardado cifrado',
    checking: 'Revisando el almacén cifrado',
    unread: 'No se pudo leer el almacén cifrado',
    inKeychain: 'guardado cifrado',
    import: {
      keychain: 'Los valores se copian al almacén cifrado de Moly. Nada se guarda en texto plano.',
      copied: '{names}: el valor se copia al almacén cifrado de Moly.'
    }
  },
  shortcuts: {
    help: 'Elige un atajo y pulsa una combinación nueva con Ctrl o Alt.',
    invalid:
      'Usa una combinación única con Ctrl o Alt y una tecla de carácter, navegación o función.'
  },
  settings: {
    tasksOnThisMac: 'Tareas a la vez en este equipo',
    machineStatus: {
      one: 'Este equipo: {cores} núcleo, {memoryGB} GB · ocupado ahora al {busyPct}%',
      many: 'Este equipo: {cores} núcleos, {memoryGB} GB · ocupado ahora al {busyPct}%'
    },
    languageSystemMissing:
      'Moly aún no está en el idioma de tu Windows, así que se muestra en inglés.',
    lid: {
      menuNote:
        'Mientras Moly mantiene el equipo despierto. Cuando termina el trabajo, Moly restablece tu ajuste de Windows.',
      sleep: 'Suspender, como decida Windows',
      sleepLine: 'Moly no toca los ajustes de Windows.',
      sleepRow: 'Moly no toca los ajustes de Windows.',
      adapterLine:
        'Mientras dura el trabajo, la acción de la tapa de Windows con el cargador pasa a No hacer nada. Con batería el portátil se suspende igualmente.',
      batteryLine: 'Dentro de una bolsa cerrada el portátil puede calentarse y agotar la batería.',
      adapterRow: 'Con batería el portátil se suspende igualmente.'
    }
  },
  board: {
    firstRunBody:
      'Elige una carpeta de tu equipo y dile a un agente qué construir. Todo lo que te necesite aparecerá aquí.'
  },
  risk: {
    reasons: {
      elsewhere: 'usa archivos en otra parte de este equipo'
    }
  },
  boardMenu: {
    thisMac: 'Este equipo'
  },
  idle: {
    removeBody:
      'Elimina de este equipo la carpeta y los chats de este worktree. Su trabajo ya está fusionado, así que no se pierde nada.'
  },
  storage: {
    auto: {
      on: 'Una vez al día, cuando el equipo lleva al menos 10 minutos sin usarse, Moly libera los tipos marcados abajo cuando superan la antigüedad. Nunca toca las sesiones activas.'
    },
    lead: 'Lo que Moly y sus agentes guardan en este equipo.',
    keptByMoly: 'guardado por Moly en este equipo',
    showTitle: 'Mostrar {kind} en el Explorador de archivos',
    freeAllConfirm:
      '¿Liberar {size}? Los chats y los puntos de retroceso van a la Papelera de reciclaje; el resto se elimina.',
    inTrash: 'En la Papelera de reciclaje',
    trashNote:
      'Movido a la Papelera de reciclaje. Vacía la Papelera de reciclaje para recuperar el espacio.',
    confirm: {
      chats: '¿Mover {size} de chats antiguos a la Papelera de reciclaje?',
      checkpoints: '¿Mover {size} de puntos de retroceso a la Papelera de reciclaje?'
    }
  },
  chat: {
    isolationRefused: 'Se rechazó “{title}”: toca archivos de acceso que esta sesión no puede usar'
  },
  orchestrator: {
    task: {
      waits: {
        slotUnlimited: 'Empieza en cuanto el equipo tenga hueco'
      }
    },
    whereWorkGoes: {
      thisMac: 'El trabajo terminado se guarda en tu proyecto en este equipo.',
      github: 'El trabajo terminado espera en este equipo hasta que lo envíes a GitHub.',
      explain:
        'Tu proyecto es la carpeta de este equipo. GitHub guarda una copia en línea que otros pueden ver.'
    },
    checkingLine: {
      waitsForRoom: 'Espera hueco en este equipo'
    },
    pace: {
      unlimitedLine:
        'Lo más rápido, y lo que más rápido gasta los límites de tu plan. Solo se frena mientras el equipo está ocupado o su memoria está llena.',
      holdReason: {
        thisMac: 'el límite de todo el equipo',
        memory: 'la memoria del equipo está llena',
        load: 'el equipo está ocupado'
      }
    }
  },
  linear: {
    accounts: {
      migrationFailed:
        'No se pudo terminar de migrar las conexiones de Linear guardadas. Reinicia Moly.',
      migrationSkipped:
        'No se pudieron mover {count} claves de Linear guardadas. Se conservaron sus entradas de servidor. Reinicia Moly.',
      migrationCleanupFailed:
        'Las conexiones de Linear se migraron, pero no se pudieron eliminar algunos secretos antiguos del almacén cifrado de Moly.',
      cleanupFailed:
        'No se pudo eliminar la clave de Linear del almacén cifrado de Moly. Inténtalo de nuevo.'
    },
    tools: {
      keyUnreadable: 'Moly no pudo leer la clave de Linear de este espacio en su almacén cifrado.'
    },
    key: {
      detail:
        'Elige una cuenta de Linear en Cuentas, en los ajustes de este espacio. Las credenciales se quedan en el almacén cifrado de Moly; los agentes llegan a Linear a través de Moly.',
      missing: '{server} no tiene clave en el almacén cifrado'
    }
  },
  errors: {
    retiredSecretCleanupFailed:
      'No se pudo quitar del almacén cifrado de Moly un token de una integración retirada. Moly lo reintentará en el próximo inicio.',
    images: {
      migrationSkipped:
        'No se pudieron mover {count} claves de Linear guardadas. Se conservaron sus entradas de servidor. Reinicia Moly.',
      migrationCleanupFailed:
        'Las conexiones de Linear se migraron, pero no se pudieron eliminar algunos secretos antiguos del almacén cifrado de Moly.'
    },
    mcp: {
      cleanupFailed:
        'Se guardaron los ajustes de MCP, pero no se pudieron quitar del almacén cifrado de Moly las credenciales sin uso',
      rollbackCleanupFailed:
        'No se guardaron los ajustes de MCP. Las credenciales existentes siguen intactas, pero no se pudieron quitar del almacén cifrado de Moly las credenciales preparadas',
      migrationFailed:
        'No se pudieron mover los servidores MCP a Ajustes: no se pudieron copiar sus secretos en el almacén cifrado de Moly. No se cambió nada. Reinicia Moly para intentarlo de nuevo.',
      migrationCleanupFailed:
        'Los servidores MCP se movieron a Ajustes, pero no se pudieron eliminar algunos secretos antiguos del almacén cifrado de Moly. Moly lo reintentará en el próximo inicio.',
      secretMissing: 'falta el secreto en el almacén cifrado'
    },
    accountCredentialsRemoveFailed: 'No se pudo eliminar el archivo de credenciales de esta cuenta',
    notificationFailed:
      'No se pudo mostrar una notificación. Comprueba que las notificaciones de Moly estén activadas en Configuración de Windows › Sistema › Notificaciones.',
    keychain: {
      notOwned: 'El nombre del secreto debe empezar por molylab:'
    }
  }
}
