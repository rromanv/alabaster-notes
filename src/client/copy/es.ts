import type { CopyKey, CopyParams, approved as enApproved, proposed as enProposed } from './en.ts'
import { extractPlaceholders, formatTemplate } from './format-string.ts'

/**
 * The Spanish copy catalog, strictly type-checked 1:1 against `en.ts`.
 * Voice follows `COPY.md` in calm, plainspoken, neutral international Spanish (`tú`).
 */
export const approved: Record<keyof typeof enApproved, string> = {
  'app.name': 'Alabaster Notes',
  'app.shortName': 'Alabaster',
  'app.tagline': 'Cada nota, una ofrenda fragante.',

  'nav.library': 'Biblioteca',
  'nav.setlists': 'Listas',
  'nav.settings': 'Ajustes',

  'readiness.readyOffline.title': 'Listo sin conexión.',
  'readiness.readyOffline.body':
    'Tu biblioteca está guardada en este dispositivo y lista para ensayar o tocar, incluso en modo avión.',
  'readiness.incompleteSetup':
    'Conéctate a internet para terminar de preparar tu cancionero para usarlo sin conexión.',
  'readiness.downloading': 'Trayendo tus canciones a este dispositivo…',

  'access.denied':
    'Esta cuenta no ha sido invitada a Alabaster Notes. Comunícate con la persona que te invitó.',

  'empty.library.headline': 'Tu cancionero está vacío.',
  'empty.setlists.headline': 'Aún no hay listas.',
  'empty.drafts.headline': 'No hay borradores en curso.',

  'diagram.unavailable': 'Este acorde se conserva, pero aún no hay un diagrama disponible.',

  'empty.library.body': 'Empieza una canción nueva desde cero o trae cifrados que ya tengas.',
  'empty.drafts.body':
    'Aquí quedan tus ideas sin terminar hasta que quieras pasarlas a tu biblioteca principal.',
  'empty.search.headline': 'Ninguna canción coincide con “{query}”.',
  'empty.search.body': 'Prueba con una línea de la letra, autor, etiqueta o tonalidad.',
  'action.newSong': 'Nueva canción',
  'action.importCharts': 'Importar cifrados',
  'action.startDraft': 'Nuevo borrador',
  'action.clearSearch': 'Limpiar búsqueda',

  'save.saved': 'Guardado',
  'save.saving': 'Guardando…',
  'save.savedOnDevice': 'Guardado en este dispositivo',
  'save.unsaved': 'Tus últimos cambios no se han guardado. Sigue editando o exporta una copia.',
  'save.failed': 'No se pudo guardar — toca para reintentar o exporta una copia.',

  'import.invalidChart':
    'Algunas partes de este cifrado no se pudieron leer. Revísalas y corrígelas antes de guardar.',

  // Slice B3: el editor de cifrados.
  'save.unsavedShort': 'Cambios sin guardar',
  'palette.basedOnKey':
    'Sugerencias según la tonalidad de {key}. Nada cambia hasta que elijas una opción.',
  'palette.noKey': 'Elige una tonalidad para explorar sugerencias de acordes.',
  'editor.customFormatting':
    'Este cifrado tiene formato personalizado que el editor visual aún no admite. Puedes seguir editándolo con seguridad en modo Fuente.',

  // Slice C1: listas, Modo escenario y actualizaciones sin interrupciones.
  'empty.setlists.body':
    'Reúne canciones para tu próximo ensayo o reunión, cada una en la tonalidad adecuada.',
  'action.createSetlist': 'Crear lista',
  'setlist.overrideNote': 'Ajustado solo para esta lista. Tu arreglo original queda intacto.',
  'perform.wakeLockUnavailable':
    'Este dispositivo aún puede atenuar o bloquear la pantalla. Revisa los ajustes de pantalla antes de tocar.',
  'update.ready':
    'Hay una nueva versión de Alabaster Notes lista. Actualiza cuando tengas un momento para aplicarla.',
  'setlist.missingArrangement':
    'El arreglo “{name}” ya no está en tu biblioteca. Elige otro arreglo o quítalo de esta lista.',

  // Slice C2: respaldo completo, restauración, cierre de sesión y borrado local.
  'backup.reminder.headline': 'Conserva una copia que siempre sea tuya.',
  'backup.reminder.body':
    'Los navegadores a veces limpian el almacenamiento local. Exporta un respaldo completo a Archivos o iCloud Drive para mantener a salvo tus canciones, listas y arreglos.',
  'backup.lastBackup': 'Último respaldo: {date}',
  'backup.neverExported': 'Aún no has exportado ningún respaldo',
  'backup.restored': 'Tu respaldo ha sido restaurado.',
  'backup.creationFailed':
    'No se pudo crear tu respaldo. Intenta de nuevo antes de quitar este dispositivo.',
  'backup.restoreRejected':
    'No se pudo restaurar este respaldo. Tu biblioteca actual no ha cambiado.',
  'account.signOut.body':
    'Cierra la sesión de sincronización en línea en este dispositivo. Tu biblioteca local permanece aquí salvo que elijas quitarla.',
  'account.remove.unsyncedHeadline': 'Tienes cambios que aún no se han sincronizado.',
  'account.remove.unsyncedBody':
    'Quitar este dispositivo borrará su copia local de tu biblioteca. Exporta primero un respaldo para no perder tu trabajo reciente.',
  'action.exportBackupFirst': 'Exportar respaldo primero',
  'action.removeLocalData': 'Quitar datos locales',

  // Slice C3: sincronización incremental y recuperación de conflictos.
  'storage.full':
    'Este dispositivo tiene poco espacio disponible. Exporta un respaldo antes de hacer más cambios.',
  'sync.upToDate': 'Todos los cambios están al día.',
  'sync.offline':
    'Trabajando sin conexión. Los cambios guardados permanecen en este dispositivo y se sincronizarán cuando vuelvas a conectarte.',
  'sync.authRequired':
    'Inicia sesión de nuevo para sincronizar tus últimos cambios. Mientras tanto puedes seguir leyendo y editando sin conexión.',
  'sync.paused':
    'La sincronización está en pausa por ahora. Puedes seguir trabajando en este dispositivo o exportar un respaldo cuando quieras.',
  'sync.conflict.headline': 'Existen dos versiones de “{title}”.',
  'sync.conflict.body':
    'Esta canción también se editó en otro dispositivo mientras estabas sin conexión. Se conservaron ambas versiones: elige cuál mantener o guarda ambas como arreglos separados.',
  'action.compareVersions': 'Comparar versiones',
  'action.keepBothArrangements': 'Conservar ambas como arreglos',
}

export const proposed: Record<keyof typeof enProposed, string> = {
  'a11y.skipToContent': 'Ir al contenido principal',
  'nav.landmark': 'Navegación principal',

  'recovery.chunkFailed':
    'Una parte de Alabaster Notes no se cargó. Recarga para intentarlo de nuevo.',
  'action.reload': 'Recargar',
  'action.tryAgain': 'Intentar de nuevo',

  'readiness.checking': 'Comprobando este dispositivo…',
  'readiness.notOnDevice': 'Tu cancionero aún no está en este dispositivo.',
  'readiness.songbookSaved': 'Tu cancionero está guardado en este dispositivo.',
  'readiness.appSaved':
    'Alabaster Notes está guardado en este dispositivo para usarse sin conexión.',
  'readiness.savingApp': 'Guardando Alabaster Notes en este dispositivo para usarlo sin conexión…',
  'readiness.appIncomplete':
    'Algunas partes de Alabaster Notes no están guardadas en este dispositivo. Intenta de nuevo para guardar lo que falta.',
  'readiness.appOutdated':
    'Esta ventana está usando otra versión de Alabaster Notes. Recarga para usar la versión guardada en este dispositivo.',
  'readiness.appDetached':
    'Alabaster Notes está guardado en este dispositivo, pero esta ventana aún no lo usa. Recarga para usarlo sin conexión.',
  'readiness.appSuperseded':
    'Hay otra versión de Alabaster Notes guardada en este dispositivo. Cierra todas las ventanas de Alabaster Notes y ábrelo de nuevo para usarla.',
  'readiness.appError':
    'No se pudo guardar Alabaster Notes para usarlo sin conexión. Intenta de nuevo en un momento.',
  'readiness.appConnectOffline':
    'Conéctate a internet para terminar de guardar Alabaster Notes en este dispositivo.',
  'readiness.offlineUnavailable':
    'El uso sin conexión no está disponible en este navegador. Aún puedes usar Alabaster Notes mientras tengas conexión.',

  'storage.blocked':
    'Alabaster Notes está abierto en otra pestaña o ventana. Ciérrala allí para continuar.',
  'storage.reloadRequired':
    'Una versión más reciente de Alabaster Notes actualizó los datos de este dispositivo. Recarga para continuar.',
  'storage.unavailable':
    'Alabaster Notes no ha borrado nada, pero el almacenamiento del dispositivo no está disponible ahora mismo. Intenta de nuevo.',

  'settings.offlineHeading': 'Estado sin conexión',
  'settings.aboutHeading': 'Acerca de',
  'settings.version': 'Versión',

  // Slice A3.
  'action.signIn': 'Iniciar sesión',
  'action.cancel': 'Cancelar',

  'enroll.signInToFinish': 'Inicia sesión para traer tu cancionero a este dispositivo.',
  'enroll.noLibrary':
    'Esta cuenta aún no tiene un cancionero. Comunícate con la persona que te invitó.',
  'enroll.unreachable':
    'Alabaster Notes no puede comunicarse con tu cancionero en línea ahora mismo. Intenta de nuevo en un momento.',
  'enroll.serverError':
    'Algo salió mal de nuestro lado al traer tu cancionero a este dispositivo. Intenta de nuevo en un momento.',
  'enroll.occupiedUnverified':
    'La configuración se detuvo porque no se pudieron verificar datos locales existentes. No se borró nada; no quites los datos locales. Revisa la cuenta original y el espacio, o comunícate con la persona propietaria.',
  'enroll.failed':
    'No se pudo traer tu cancionero a este dispositivo, así que aún no se guardó nada. Intenta de nuevo.',
  'enroll.storageFull':
    'Este dispositivo no tiene suficiente espacio libre para tu cancionero. Libera espacio e intenta de nuevo.',

  'account.heading': 'Cuenta',
  'account.owner': 'Cancionero de este dispositivo: {email}',
  'account.support': 'Para soporte',
  'account.id': 'ID de cuenta',
  'account.safe': 'Tu cancionero permanece guardado en este dispositivo.',
  'account.signedOut': 'Has cerrado sesión por ahora.',
  'account.mismatch':
    'Iniciaste sesión como {current}. El cancionero guardado en este dispositivo pertenece a {owner}.',
  'account.mismatchIncomplete':
    'Iniciaste sesión como {current}. Este dispositivo empezó a preparar el cancionero de {owner}, pero aún no se ha descargado.',
  'account.switchAction': 'Cambiar a {current}',
  'account.switch.title': '¿Cambiar este dispositivo a {current}?',
  'account.switch.backupOptional': 'Exportar respaldo (opcional)',
  'account.switch.body':
    'El cancionero de {owner} queda guardado en este dispositivo y no cambiará. Para volver a usarlo, inicia sesión como {owner} y cambia de cuenta.',
  'account.switch.bodyIncomplete':
    'El cancionero de {owner} aún no se ha descargado en este dispositivo. Puedes volver después iniciando sesión como {owner}.',
  'account.switch.unsynced':
    '{owner} tiene cambios sin sincronizar. Permanecen guardados en este dispositivo.',
  'account.switch.unsyncedUnknown':
    'Nada ha cambiado. No se puede leer el cancionero de {owner} en este momento, así que Alabaster Notes no puede comprobar si hay cambios sin sincronizar. Intenta de nuevo antes de cambiar.',
  'account.switch.confirm': 'Cambiar de cuenta',

  // Slice B2: biblioteca, canciones, importación, exportación y Acerca de.
  'library.count.one': '1 canción',
  'library.count.other': '{count} canciones',
  'drafts.count.one': '1 borrador',
  'drafts.count.other': '{count} borradores',
  'library.search.label': 'Buscar en tu cancionero',
  'library.search.preparing': 'Buscando en títulos mientras se prepara la búsqueda completa…',
  'library.search.updating': 'Actualizando resultados de búsqueda…',
  'library.search.limited':
    'La búsqueda está limitada por ahora. Aún puedes explorar tus canciones.',
  'library.search.titlesOnly':
    'Por ahora solo se buscan títulos. Intenta de nuevo para una búsqueda completa.',
  'library.search.delayed':
    'Los resultados pueden estar desactualizados. Intenta de nuevo para actualizarlos.',
  'library.search.summary': '{results} — Orden: {order}',
  'library.search.changed':
    'Las canciones mostradas se actualizaron. Revísalas e intenta de nuevo.',
  'library.sort.label': 'Ordenar',
  'library.sort.relevance': 'Relevancia',
  'library.sort.title': 'Título A–Z',
  'library.sort.recent': 'Editadas recientemente',
  'library.filter.favorites': 'Favoritas',
  'library.filter.language': 'Idioma',
  'library.filter.anyLanguage': 'Cualquier idioma',
  'library.filter.tags': 'Etiquetas',
  'library.filter.status': 'Mostrar',
  'library.status.active': 'Canciones activas',
  'library.status.drafts': 'Borradores',
  'library.status.archived': 'Archivadas',
  'library.empty.filtered': 'Ninguna canción coincide con estos filtros.',
  'library.showMore': 'Mostrar más canciones',
  'library.select': 'Seleccionar',
  'library.selectAll': 'Seleccionar todo ({count})',
  'library.selectDone': 'Listo',
  'library.selectedCount': 'Selección: {count}',

  'song.draft': 'Borrador',
  'song.finished': 'Terminada',
  'song.archived': 'Archivada',
  'song.lastEdited': 'Última edición: {date}',
  'song.favorite': 'Marcar “{title}” como favorita',
  'song.notFound': 'Esta canción no está en tu cancionero.',
  'song.backToLibrary': 'Volver a la biblioteca',
  'song.noChart':
    'Esta canción aún no tiene cifrado. Escribe uno con Editar cifrado o agrega uno desde Importar cifrados.',
  'song.arrangement': 'Arreglo',
  'song.actions': 'Acciones de la canción',
  'song.moreActions': 'Más acciones de la canción',
  'song.group.song': 'Canción',
  'song.group.arrangement': 'Arreglo',
  'song.group.export': 'Exportar',
  'song.tags': 'Etiquetas',
  'song.notes': 'Notas',
  'song.details': 'Detalles',
  'song.chart': 'Cifrado',

  'action.editDetails': 'Editar detalles',
  'action.markDraft': 'Marcar como borrador',
  'action.markFinished': 'Marcar como terminada',
  'action.duplicateSong': 'Duplicar canción',
  'action.addArrangement': 'Agregar arreglo',
  'action.renameArrangement': 'Renombrar arreglo',
  'action.deleteArrangement': 'Eliminar arreglo',
  'action.archive': 'Archivar',
  'action.restore': 'Restaurar',
  'action.deleteSong': 'Eliminar canción',
  'action.save': 'Guardar',
  'action.loadLatest': 'Cargar última versión',
  'action.exportCopy': 'Exportar una copia',
  'action.keepEditing': 'Seguir editando',
  'action.leave': 'Salir sin guardar',
  'action.rename': 'Renombrar',

  'confirm.deleteSong.title': '¿Eliminar “{title}”?',
  'confirm.deleteSong.body':
    'Esto quita la canción y todos sus arreglos de tu cancionero. No se puede deshacer.',
  'confirm.deleteArrangement.title': '¿Eliminar el arreglo “{name}”?',
  'confirm.deleteArrangement.body':
    'La canción y sus demás arreglos permanecen en tu cancionero. Solo se elimina este arreglo, y no se puede deshacer.',
  'confirm.archive.title': '¿Archivar “{title}”?',
  'confirm.archive.body':
    'Las canciones archivadas salen de tu lista principal pero permanecen en tu cancionero. Puedes restaurarlas cuando quieras.',
  'confirm.leave.title': '¿Salir sin guardar?',
  'confirm.leave.body': 'Tus cambios aún no se han guardado. Si sales ahora, no se conservarán.',
  'confirm.leave.conflictBody':
    'El cifrado en pantalla ya no es la versión guardada. Para conservarlo, quédate y exporta una copia.',
  'song.actionFailed': 'Ese cambio no se guardó. Intenta de nuevo en un momento.',
  'song.changedElsewhere':
    'Esta canción cambió en otra ventana, así que ese cambio no se guardó. Revísala e intenta de nuevo.',
  'rename.title': 'Renombrar arreglo',
  'rename.label': 'Nombre del arreglo',
  'rename.description': 'El nuevo nombre aparecerá dondequiera que figure este arreglo.',
  'rename.error.empty': 'Dale un nombre al arreglo.',

  'name.original': 'Original',
  'name.copy': '{name} (copia)',
  'name.imported': 'Importado',
  'name.untitled': 'Canción sin título',

  'form.newTitle': 'Nueva canción',
  'form.newDraftTitle': 'Nuevo borrador',
  'form.editTitle': 'Editar detalles',
  'form.editTitleOf': 'Editar “{title}”',
  'form.songGroup': 'Detalles de la canción',
  'form.chartGroup': 'Detalles del cifrado para “{name}”',
  'form.chartGroupNew': 'Detalles del cifrado',
  'form.title': 'Título',
  'form.alternateTitle': 'Título alternativo',
  'form.language': 'Idioma',
  'form.languageNone': 'Sin especificar',
  'form.languageEnglish': 'Inglés',
  'form.languageSpanish': 'Español',
  'form.notes': 'Notas',
  'form.sourceReference': 'Referencia de origen',
  'form.tags': 'Etiquetas',
  'form.tagsHint': 'Separa las etiquetas con comas.',
  'form.removeTag': 'Quitar la etiqueta “{tag}”',
  'form.draft': 'Guardar como borrador',
  'form.artist': 'Artista',
  'form.composer': 'Compositor',
  'form.addArtist': 'Agregar artista',
  'form.addComposer': 'Agregar compositor',
  'form.removeEntry': 'Quitar “{value}”',
  'form.removeEmptyArtist': 'Quitar esta línea vacía de artista',
  'form.removeEmptyComposer': 'Quitar esta línea vacía de compositor',
  'form.artistN': 'Artista {n}',
  'form.composerN': 'Compositor {n}',
  'form.key': 'Tonalidad',
  'form.keyNone': 'Sin especificar',
  'form.tempo': 'Tempo (BPM)',
  'form.time': 'Compás',
  'form.copyright': 'Derechos de autor',
  'form.error.title': 'Dale un título a la canción.',
  'form.error.tooLong': 'Es demasiado largo.',
  'form.error.braces': 'Aquí no se pueden usar llaves ni saltos de línea.',
  'form.error.tempo': 'Usa un número entero de pulsos por minuto.',
  'form.error.time': 'Usa un compás como 4/4.',
  'form.changed':
    'Esta canción cambió en otra ventana. Tus cambios siguen aquí: carga la última versión o sigue editando.',
  'form.deletedElsewhere':
    'Esta canción se eliminó en otra ventana. Tus cambios siguen aquí: exporta una copia para conservarlos.',
  'form.chartDeletedElsewhere':
    'El cifrado que estabas editando se eliminó en otra ventana. Tus cambios siguen aquí: exporta una copia para conservarlos.',
  'form.bothChanged': 'Cambió en ambas ventanas; tus cambios se conservan aquí: {fields}',
  'form.storageFull':
    'Este dispositivo tiene poco espacio disponible, así que este cambio no se guardó. Libera espacio o exporta una copia e intenta de nuevo.',
  'song.storageFull':
    'Este dispositivo tiene poco espacio disponible, así que ese cambio no se guardó. Libera espacio en tu dispositivo e intenta de nuevo.',
  'form.unsavedHeading': 'Cifrado',

  'action.import': 'Importar {count} cifrados',
  'action.importOne': 'Importar 1 cifrado',
  'action.clearSkipped': 'Quitar omitidos',
  'action.clearList': 'Limpiar lista',
  'action.reviewPaste': 'Revisar texto pegado',
  'action.showChart': 'Mostrar cifrado',
  'action.hideChart': 'Ocultar cifrado',
  'action.editChartText': 'Editar texto del cifrado',
  'action.useSuggestion': 'Usar “{value}” como {field}',
  'import.title': 'Importar cifrados',
  'import.intro':
    'Elige archivos, toma una foto o pega texto. Revisa cada cifrado antes de guardarlo.',
  'import.filesLabel': 'Archivos: texto, ChordPro, OnSong, ZIP, imágenes o PDF',
  'import.fileHint':
    'Puede que necesites conexión para cargar el lector de PDF la primera vez. Los archivos de escaneo para imágenes y PDF escaneados solo se descargan si lo confirmas.',
  'import.pasteAction': 'Pegar texto',
  'import.cameraFallback':
    'No se agregó ninguna foto. Puedes elegir una imagen, un PDF o un archivo de cifrado.',
  'import.route.scans':
    'Las imágenes y los PDF pasan a la sección de escaneo de abajo. Revisa su estado ahí.',
  'import.route.charts':
    'En la lista de importación de abajo verás los cifrados para revisar o cualquier aviso.',
  'import.route.mixed':
    'Las imágenes y los PDF pasan a la sección de escaneo. Revisa más abajo los demás archivos.',
  'import.route.busy':
    'El escaneo está ocupado, así que no se agregaron imágenes ni PDF. Vuelve a elegirlos cuando termine. Si elegiste otros archivos, revísalos abajo.',
  'import.reading': 'Leyendo archivos…',
  'import.readyCount.one': '1 cifrado listo para revisar.',
  'import.readyCount.other': '{count} cifrados listos para revisar.',
  'import.pasteLabel': 'Pega un cifrado',
  'import.pastedName': 'Texto pegado',
  'import.review.summary': 'Agregados a la lista de importación: {added}. Aún aquí: {remaining}.',
  'import.review.position': 'Parte n.º {position}',
  'import.review.pasteLimit':
    'Este texto es demasiado grande. Cópialo en un lugar seguro y pega menos a la vez.',
  'import.review.tooLarge':
    'Esta parte es demasiado grande. Acórtala o divídela en partes más pequeñas e intenta de nuevo.',
  'import.review.tooMany':
    'La lista de importación estaba llena. Importa o quita algunos cifrados e intenta de nuevo.',
  'import.review.empty': 'Agrega texto a esta parte o descártala.',
  'import.review.unreadable':
    'Quita el carácter ilegible en la posición {position} e intenta de nuevo.',
  'import.review.readFailed': 'No se pudo comparar esta parte con tu cancionero. Intenta de nuevo.',
  'import.review.retry': 'Reintentar con las partes restantes',
  'import.review.discard': 'Descartar esta parte',
  'import.review.previous': 'Parte anterior',
  'import.review.next': 'Parte siguiente',
  'import.review.leave':
    'Los cifrados que ya importaste seguirán en tu cancionero. Al salir, se borrarán el texto sin importar, la lista de importación y los escaneos temporales.',
  'import.format': 'Formato',
  'import.format.chordpro': 'ChordPro',
  'import.format.onsong': 'OnSong',
  'import.format.chordsOverLyrics': 'Acordes sobre la letra',
  'import.format.lyricsOnly': 'Solo letra',
  'import.chartText': 'Texto del cifrado',
  'import.choice': 'Qué hacer',
  'import.choice.new': 'Importar como canción nueva',
  'import.choice.arrangement': 'Agregar como arreglo',
  'import.choice.skip': 'Omitir',
  'import.target': 'Canción',
  'import.chooseSong': 'Elige una canción…',
  'import.targetGroup.thisImport': 'En esta importación',
  'import.targetGroup.songbook': 'En tu cancionero',
  'import.targetOption.inImport': '{title} (canción nueva)',
  'import.targetOption.inImportDetail': '{title} — {detail} (canción nueva)',
  'import.arrangementName': 'Nombre del arreglo',
  'import.matchedInImport': 'Se agregará como arreglo de “{title}” de esta importación.',
  'import.matchedInSongbook': 'Se agregará como arreglo de “{title}” en tu cancionero.',
  'import.linkedChildren.one':
    '1 cifrado más de esta importación se agregará como arreglo de esta canción.',
  'import.linkedChildren.other':
    '{count} cifrados más de esta importación se agregarán como arreglos de esta canción.',
  'import.drafts': 'Guardar canciones nuevas como borradores',
  'import.sameChart': 'Este cifrado ya está en tu cancionero.',
  'import.sameTitle': 'Ya existe una canción llamada “{title}” en tu cancionero.',
  'import.sameTitleInImport': 'Otro cifrado de esta importación tiene el mismo título.',
  'import.field.title': 'título',
  'import.field.artist': 'artista',
  'import.problems': 'Líneas para revisar',
  'import.flag.checkTitle': 'Revisa el título.',
  'import.flag.tabs':
    'Línea {line}: esta línea de acordes usa tabulaciones, así que los acordes pueden desplazarse una o dos letras.',
  'import.flag.maybeChords':
    'Línea {line}: podría ser una línea de acordes. Se conserva tal como está escrita.',
  'import.flag.padded': 'Línea {line}: algunos acordes quedan más allá del final de la letra.',
  'import.flag.bracketText':
    'Línea {line}: el texto entre corchetes puede interpretarse como acordes.',
  'import.flag.braceText': 'Línea {line}: el texto entre llaves puede interpretarse como formato.',
  'import.flag.hashText':
    'Línea {line}: una línea que empieza con # queda oculta y no se muestra en el cifrado.',
  'import.flag.unknownHeader':
    'Línea {line}: este encabezado se conserva como una nota visible en el cifrado.',
  'import.flag.headerBraces':
    'Línea {line}: este encabezado tiene llaves, así que se conserva tal como está escrito.',
  'import.flag.headerValue':
    'Línea {line}: parece un encabezado, pero su valor no encaja, así que se conserva tal como está escrito.',
  'import.flag.readAsDetails':
    'Línea {line}: se leyó como detalle de la canción. Si es parte de la letra, edita el texto del cifrado.',
  'import.flag.invalidEdit':
    'El título o la tonalidad no se pueden escribir en este cifrado tal como están.',
  'import.flag.tooLarge':
    'Este cifrado es demasiado grande para guardarlo así. Acorta el texto del cifrado o el nombre del arreglo.',
  'import.rejected': 'No importados',
  'import.reject.type':
    '{name}: este tipo de archivo no se puede importar aquí. Usa ChordPro, OnSong o texto sin formato, o elige una imagen o un PDF directamente.',
  'import.reject.setlistHelper':
    '{name}: los archivos CSV y HTML no se importan como cifrados. Si es una exportación de Setlist Helper, usa Listas → Importar lista.',
  'import.reject.unreadable':
    '{name}: este archivo no se pudo leer como texto. Guárdalo como texto UTF-8 e intenta de nuevo.',
  'import.reject.tooLarge': '{name}: este cifrado es demasiado grande para importarlo.',
  'import.reject.empty': '{name}: este archivo está vacío.',
  'import.reject.tooMany': '{name}: solo se pueden importar {max} cifrados a la vez.',
  'import.reject.tooManyZips': '{name}: solo se pueden abrir {max} archivos ZIP a la vez.',
  'import.reject.nestedZip':
    '{name}: los archivos ZIP dentro de otro ZIP no se abren automáticamente. Descomprímelo primero para importar los cifrados de adentro.',
  'import.reject.zipEmpty': '{name}: este archivo ZIP no contiene ningún archivo de cifrado.',
  'import.reject.zipTooLarge':
    '{name}: este archivo ZIP es demasiado grande para abrirlo. Divídelo en archivos ZIP más pequeños o importa los cifrados directamente.',
  'import.reject.zipTooManyEntries':
    '{name}: este archivo ZIP tiene demasiados archivos para abrirlos de una vez. Impórtalos en lotes más pequeños.',
  'import.reject.zipEncrypted':
    '{name}: los archivos ZIP protegidos con contraseña no se pueden importar. Descomprímelo primero para importar los cifrados de adentro.',
  'import.reject.zipUnsafe':
    '{name}: este archivo ZIP tiene nombres de archivo o enlaces no seguros y no se puede abrir. Exporta un ZIP nuevo o importa los archivos de cifrado originales.',
  'import.reject.zipCorrupted':
    '{name}: no se pudo abrir este archivo ZIP. Intenta exportarlo o comprimirlo de nuevo.',
  'import.reject.zipLoadFailed':
    '{name}: la compatibilidad con archivos ZIP no se pudo cargar ahora mismo. Recarga la página con conexión o importa los cifrados uno por uno.',
  'import.reject.backupManifest':
    '{name}: los datos del respaldo no se importan aquí, solo los cifrados individuales. Usa Ajustes → Respaldo y restauración para restaurar tu cancionero completo.',
  'import.reject.setlistManifest':
    '{name}: el orden de la lista no se importa aquí, solo los cifrados individuales. Usa Listas para importar un paquete de lista.',
  'import.reject.chartsManifest':
    '{name}: no se pudieron leer los detalles de los arreglos, así que los cifrados incluidos se revisan uno por uno.',
  'import.reject.chartsManifestVersion':
    '{name}: los detalles de los arreglos se crearon con una versión más nueva de Alabaster Notes, así que los cifrados incluidos se revisan uno por uno.',
  'import.rejectMore.type': '{name}: {count} archivos más no compatibles no se importaron.',
  'import.rejectMore.tooLarge':
    '{name}: {count} cifrados más son demasiado grandes para importarlos.',
  'import.rejectMore.tooMany': '{name}: {count} cifrados más superan el límite de {max} cifrados.',
  'import.rejectMore.nestedZip':
    '{name}: {count} archivos ZIP más dentro de este ZIP no se abrieron.',
  'import.rejectMore.unreadable':
    '{name}: {count} archivos más no se pudieron leer como texto UTF-8.',
  'import.rejectMore.empty': '{name}: {count} archivos más están vacíos.',
  'import.rejectMore.other': '{name}: {count} archivos más no se importaron.',
  'import.rejectMore.loose': '{count} archivos más no se importaron.',
  'import.rejectMore.setlistHelper':
    '{count} archivos CSV o HTML más no se importaron como cifrados. Si son exportaciones de Setlist Helper, usa Listas → Importar lista.',
  'import.rejectMore.looseTooMany': '{count} cifrados más superan el límite de {max} cifrados.',
  'import.rejectMore.looseTooManyZips':
    '{count} archivos ZIP más superan el límite de {max} archivos ZIP.',
  'import.rejectMore.looseZipLoadFailed':
    '{count} archivos ZIP más no se pudieron abrir porque la compatibilidad con ZIP no se pudo cargar ahora mismo. Recarga la página con conexión o importa cifrados individuales.',
  'import.done.one': '1 cifrado importado.',
  'import.done.other': '{count} cifrados importados.',
  'import.failed': 'No se importó nada, así que tu cancionero no ha cambiado. Intenta de nuevo.',
  'import.editedNote':
    'Editaste el texto de este cifrado, así que se importará tal como aparece aquí. Para leer el original de otra forma, vuelve a empezar.',
  'action.resetChartText': 'Empezar desde el original',
  'import.targetGone':
    'Esa canción se eliminó. Elige otra canción o importa esto como canción nueva.',
  'import.targetBatchGone':
    'Ese cifrado ya no se importa como canción nueva. Elige otra canción o importa esto como canción nueva.',
  'import.targetNoneLeft':
    'No queda ninguna canción a la cual agregar esto. Impórtalo como canción nueva u omítelo.',
  'import.fixFirst': 'Corrige los cifrados marcados antes de importar.',
  'import.readFailed':
    'No se pudo leer tu cancionero para revisar estos cifrados, así que no se agregó nada para revisar. Intenta de nuevo en un momento.',
  'import.storageFull':
    'Este dispositivo tiene poco espacio disponible, así que no se importó nada. Libera espacio en tu dispositivo e intenta de nuevo.',
  'import.changed':
    'Una canción que elegiste cambió o se eliminó en otra ventana, así que no se importó nada. Revisa tus elecciones e intenta de nuevo.',
  'import.rechecked': 'No se importó nada. Revisa la opción de cada cifrado e intenta de nuevo.',
  'import.nothingChosen': 'Todos los cifrados están marcados para omitir.',

  'export.chordpro': 'Exportar como ChordPro',
  'export.plainText': 'Exportar como texto simple',
  'export.preparing': 'Preparando tu archivo…',
  'export.save': 'Guardar archivo',
  'export.share': 'Compartir…',
  'export.ready': '“{name}” está listo.',
  'export.handed': 'Alabaster Notes entregó “{name}” a tu navegador.',
  'export.notBackup': 'Esto es un conjunto de archivos de cifrado, no un respaldo completo.',
  'export.leftOut': 'Omitidas (aún sin cifrado): {titles}',
  'export.nothing': 'Ninguna de estas canciones tiene aún un cifrado para exportar.',
  'export.failed': 'No se pudo preparar este archivo. Intenta de nuevo.',
  'export.revalidationFailed':
    'El cancionero o la cuenta activa cambiaron, así que este archivo no se exportó. Revisa la cuenta activa y prepáralo de nuevo.',
  'export.key': 'Tonalidad: {key}',
  'export.tempo': 'Tempo: {tempo}',
  'export.time': 'Compás: {time}',
  'export.songsFirst': 'Exportar canciones primero',

  'settings.openSource': 'Software de código abierto',
  'settings.openSourceBody':
    'Alabaster Notes incluye código de estos proyectos de código abierto. Selecciona cualquiera para leer su licencia.',
  'settings.licenseTitle': 'Licencia de {name}',
  'settings.licenseMissing': 'Esta licencia no está disponible.',
  'settings.backToSettings': 'Volver a Ajustes',

  'notFound.title': 'Esta página no está aquí.',
  'notFound.body':
    'Es posible que ese enlace esté desactualizado o mal escrito. Vuelve a la biblioteca para continuar.',
  'notFound.action': 'Ir a la biblioteca',

  // Slice B1: avisos del cifrado, secciones predeterminadas y etiquetas de diagramas.
  'chart.keptAsWritten':
    'Algunas marcas de este cifrado no son acordes que Alabaster Notes reconozca, así que se conservan tal como están escritas.',
  'chart.linesAsWritten':
    'Parte de este cifrado no se pudo leer, así que se muestra exactamente como está escrito.',
  'chart.transposeInstruction':
    'Este cifrado incluye una instrucción de transposición que no se aplica automáticamente.',
  'chart.capoHint':
    'Este cifrado sugiere capo {fret}. Alabaster Notes no ajusta sus acordes automáticamente.',
  'chart.gridNotChanged': 'Las cuadrículas de acordes de este cifrado se conservan tal como están.',
  'chart.chorusRecall': 'Coro',
  'section.verse': 'Estrofa',
  'section.chorus': 'Coro',
  'section.bridge': 'Puente',
  'section.tab': 'Tablatura',
  'section.grid': 'Cuadrícula de acordes',
  'section.intro': 'Intro',
  'section.instrumental': 'Instrumental',
  'section.outro': 'Final',
  'section.custom': 'Personalizada',
  'diagram.guitar.label': '{chord} en guitarra',
  'diagram.guitar.strings': 'Cuerdas de grave a aguda: {frets}',
  'diagram.guitar.muted': 'apagada',
  'diagram.capo': 'Capo {fret}',
  'diagram.baseFret': 'Traste {fret}',
  'diagram.piano.label': '{chord} en piano: {notes}',
  'diagram.piano.bass': 'Bajo {note}',

  // Slice B3: editor de cifrados.
  'action.editChart': 'Editar cifrado',
  'action.done': 'Listo',
  'action.undo': 'Deshacer',
  'action.redo': 'Rehacer',
  'editor.title': 'Editar cifrado',
  'editor.titleOf': 'Editar el cifrado de “{title}”',
  'editor.toolbar': 'Herramientas de edición de cifrado',
  'editor.moreActions': 'Más acciones del cifrado',
  'editor.mode.label': 'Modo de edición',
  'editor.mode.visual': 'Visual',
  'editor.mode.source': 'Fuente',
  'editor.mode.preview': 'Vista previa',
  'editor.visualLabel': 'Cifrado, editor visual',
  'editor.sourceLabel': 'Cifrado, fuente ChordPro',
  'editor.previewHeading': 'Vista previa',
  'editor.sideBySide': 'Mostrar vista previa al lado',
  'editor.hint.syntax': 'Eso forma parte del formato ChordPro. Usa el modo Fuente para agregarlo.',
  'editor.hint.plainOnly': 'Aquí solo se puede pegar texto sin formato.',
  'editor.hint.lineEnding': 'Este salto de línea no se puede cambiar aquí. Edítalo en modo Fuente.',
  'editor.hint.sourceLineEnding':
    'Eso uniría dos saltos de línea en uno, así que no cambió nada. Para quitar una línea, selecciona también su salto de línea.',
  'editor.hint.tooLong':
    'Eso haría que este cifrado supere el tamaño permitido, así que no cambió nada.',
  'editor.hint.pasteLineEnding':
    'Eso uniría dos saltos de línea en uno, así que no se pegó nada. Pégalo mejor en modo Fuente.',
  'editor.locked.details': 'Cámbialo con Editar detalles o en modo Fuente.',
  'editor.locked.source': 'Cámbialo en modo Fuente.',
  'editor.locked.section': 'Cámbialo en Secciones o en modo Fuente.',
  'editor.locked.custom': 'Conservado tal como está escrito. Cámbialo en modo Fuente.',
  'editor.role.details': 'Detalles de la canción',
  'editor.role.meta': 'Detalles del cifrado',
  'editor.role.note': 'Nota',
  'editor.role.block': 'Bloque',
  'editor.role.custom': 'Conservado tal como está',
  'editor.chordName': 'Acorde {chord}',
  'editor.cueName': 'Indicación {cue}',
  'editor.sectionEnd': 'Fin de {name}',
  'editor.visualUnavailable':
    'Parte de este cifrado no se pudo leer, así que solo se puede editar en modo Fuente.',
  'editor.visualTooLong':
    'Este cifrado es demasiado largo para el editor visual, así que solo se puede editar en modo Fuente.',
  'editor.switchedToSource':
    'Esta versión del cifrado solo se puede editar en modo Fuente, así que se abrió en ese modo.',
  'editor.visualConfirmTitle': '¿Cambiar al editor visual?',
  'action.keepSource': 'Seguir en modo Fuente',
  'action.switchToVisual': 'Cambiar a Visual',
  'editor.tooLong':
    'Este cifrado es demasiado largo para guardarlo. Acórtalo o exporta una copia para conservarlo.',
  'editor.switched':
    'Hay otro cancionero activo en este dispositivo, así que este borrador no se puede guardar ni exportar aquí. Vuelve a su cuenta original para reintentar.',
  'editor.updatedElsewhere': 'Este cifrado se actualizó en otra ventana.',
  'editor.changedElsewhere':
    'Este cifrado cambió en otra ventana. Tu versión sigue aquí: guárdala como un nuevo arreglo o carga la última versión.',
  'confirm.loadLatest.title': '¿Cargar la última versión?',
  'confirm.loadLatest.body':
    'Se reemplazará tu versión en esta ventana. Guárdala primero como nuevo arreglo si quieres conservar ambas.',
  'action.keepMine': 'Conservar mi versión',
  'action.saveAsArrangement': 'Guardar como nuevo arreglo',
  'editor.savedAsArrangement': 'Guardado como el nuevo arreglo “{name}”.',
  'editor.recovery':
    'Los cambios sin guardar de antes del cambio de cuenta siguen en esta ventana.',
  'editor.recoveryDeleted':
    'El cifrado de “{title}” de antes del cambio de cuenta sigue en esta ventana. La canción fue eliminada, así que exporta una copia para conservarlo.',
  'action.restoreThem': 'Restaurarlos',
  'action.discard': 'Descartar',
  'switch.checking': 'Comprobando si hay cambios sin guardar…',
  'switch.conflictChart':
    'El cifrado de “{title}” en pantalla ya no es la versión guardada. Exporta una copia antes de cambiar de cuenta para conservarlo.',
  'switch.unsavedChart':
    'Los cambios en el cifrado de “{title}” no se han guardado. Exporta una copia antes de cambiar de cuenta para conservarlos.',

  'palette.heading': 'Acordes',
  'palette.keyLabel': 'Tonalidad para sugerencias',
  'palette.keyChart': 'Como en el cifrado',
  'palette.scale': 'Notas en {key}: {notes}',
  'palette.triads': 'Acordes de esta tonalidad',
  'palette.sevenths': 'Acordes con séptima',
  'palette.inSong': 'Acordes en esta canción',
  'palette.typeLabel': 'Escribe un acorde',
  'palette.typeHint': 'Por ejemplo: G, Em7, Dsus4 o D/F♯.',
  'palette.invalid':
    'Alabaster Notes aún no reconoce ese acorde. Prueba con algo como G, Em7 o D/F♯.',
  'palette.current': 'Actual: {chord}',
  'palette.candidate': 'Nuevo: {chord}',
  'palette.instrument': 'Instrumento',
  'palette.placeCursor': 'Coloca el cursor en una línea de letra para agregar un acorde.',
  'palette.inPreview': 'Cambia a Visual o Fuente para agregar un acorde.',
  'action.insertChord': 'Insertar {chord}',
  'action.insertAChord': 'Insertar acorde',
  'action.replaceOnly': 'Reemplazar {chord}',
  'action.replaceChord': 'Reemplazar {from} por {to}',
  'action.removeChord': 'Quitar {chord}',
  'instrument.guitar': 'Guitarra',
  'instrument.piano': 'Piano',

  'sections.heading': 'Secciones',
  'sections.empty': 'Este cifrado aún no tiene secciones.',
  'sections.kindLabel': 'Tipo de sección',
  'sections.customName': 'Nombre de la sección',
  'sections.verseN': 'Estrofa {n}',
  'sections.malformed':
    'Algunas secciones de este cifrado no se pueden leer con claridad, así que solo se pueden cambiar en modo Fuente.',
  'sections.boundary':
    'Esta sección comparte línea con otro texto, así que solo se puede mover, duplicar o eliminar en modo Fuente.',
  'sections.looseLines':
    'Hay líneas sueltas junto a esta sección, así que reordénala en modo Fuente.',
  'sections.attribute':
    'El nombre de esta sección está escrito de una forma que solo el modo Fuente puede cambiar.',
  'sections.nameError': 'Los nombres de sección no pueden llevar llaves.',
  'sections.commentNameError': 'Usa un nombre de sección habitual como Estrofa 2, Coro o Puente.',
  'sections.emptyName': 'Dale un nombre a la sección.',
  'sections.renameTitle': 'Renombrar sección',
  'sections.renameDescription': 'El nuevo nombre aparecerá como encabezado de esta sección.',
  'sections.lineEnding':
    'Eso uniría dos saltos de línea en uno, así que no cambió nada. Edita estas líneas en modo Fuente.',
  'sections.changedMeanwhile':
    'El cifrado cambió mientras esto estaba abierto, así que no se aplicó ningún cambio. Intenta de nuevo.',
  'action.addSection': 'Agregar sección',
  'action.renameSection': 'Renombrar “{name}”',
  'action.duplicateSection': 'Duplicar “{name}”',
  'action.moveUp': 'Subir “{name}”',
  'action.moveDown': 'Bajar “{name}”',
  'action.deleteSection': 'Eliminar “{name}”',
  'confirm.deleteSection.title': '¿Eliminar la sección “{name}”?',
  'confirm.deleteSection.body':
    'Su letra y sus acordes se quitan de este cifrado. Puedes recuperarlos con Deshacer.',
  'action.delete': 'Eliminar',
  'action.duplicate': 'Duplicar',

  'source.issues': 'Líneas para revisar',
  'source.issueLine': 'Línea {line}: {message}',
  'source.issueChart': 'Todo el cifrado: {message}',
  'action.goToLine': 'Ir a la línea {line}',
  'lint.unreadableLine':
    'Esta línea no se puede leer como ChordPro, así que se muestra exactamente como está escrita.',
  'lint.sectionMismatch': 'Aquí una sección se abre o se cierra fuera de orden.',
  'lint.unclosedBlock': 'Un bloque (como una tablatura o cuadrícula de acordes) nunca se cierra.',
  'lint.invalidKey': 'Esta tonalidad no se puede leer. Usa una tonalidad como G o Em.',
  'lint.invalidCapo': 'Usa un traste de capo entre 0 y 11.',
  'lint.unsupportedChord':
    '“{text}” no es un acorde que Alabaster Notes reconozca, así que se conserva tal como está escrito.',
  'lint.unrecognizedQuality':
    '“{text}” parece un acorde, pero Alabaster Notes no reconoce su tipo, así que se conserva tal como está escrito.',
  'lint.solfegeChords':
    'Este cifrado usa acordes en solfeo, así que sus acordes se conservan tal como están escritos.',
  'lint.transposeInstruction': 'Esta instrucción de transposición no se aplica automáticamente.',
  'lint.capoHint': 'Este cifrado sugiere capo {text}. Sus acordes no se ajustan automáticamente.',
  'lint.tooLarge':
    'Este cifrado es demasiado largo para leerlo, así que se muestra exactamente como está escrito.',
  'lint.unreadable':
    'Parte de este cifrado no se pudo leer, así que se muestra exactamente como está escrito.',

  // Slice C1: listas, Modo escenario, actualizaciones y ajustes.
  'settings.build': 'Compilación',
  'settings.preferencesHeading': 'Preferencias',
  'settings.instrumentHelp':
    'Guitarra y ukelele muestran controles de capo y posiciones en el mástil; bajo y piano ocultan el capo y muestran acordes reales.',

  'update.refresh': 'Actualizar',
  'update.later': 'Más tarde',
  'update.blocked.unsaved':
    'Tus cambios sin guardar siguen aquí. Guarda o exporta una copia y luego actualiza.',
  'update.blocked.performing':
    'Otra ventana está en Modo escenario. Termina allí y luego actualiza.',
  'update.blocked.busy': 'Otra acción está terminando. Intenta actualizar de nuevo en un momento.',
  'update.blocked.unavailable': 'Esa actualización ya no está pendiente.',

  'setlists.count.one': '1 lista',
  'setlists.count.other': '{count} listas',
  'setlists.songCount.zero': 'Aún sin canciones',
  'setlists.songCount.one': '1 canción',
  'setlists.songCount.other': '{count} canciones',
  'setlists.filter.active': 'Activas',
  'setlists.filter.archived': 'Archivadas',
  'setlists.emptyArchived': 'No hay listas archivadas.',
  'setlists.import': 'Importar lista',
  'setlists.notFound': 'Esta lista no está en tu cancionero.',
  'setlists.backToList': 'Volver a Listas',

  'setlist.form.createTitle': 'Crear lista',
  'setlist.form.editTitle': 'Editar detalles de la lista',
  'setlist.form.description':
    'Ponle nombre a esta lista y agrega una fecha o notas opcionales para el ensayo o la reunión.',
  'setlist.form.name': 'Nombre de la lista',
  'setlist.form.nameRequired': 'Dale un nombre a esta lista.',
  'setlist.form.nameTooLong': 'Mantén el nombre en {max} caracteres o menos.',
  'setlist.form.date': 'Fecha (opcional)',
  'setlist.form.dateInvalid': 'Ingresa una fecha válida del calendario.',
  'setlist.form.notes': 'Notas (opcional)',
  'setlist.form.notesTooLong': 'Mantén las notas en {max} caracteres o menos.',
  'setlist.form.save': 'Guardar lista',

  'setlist.actions': 'Acciones de la lista',
  'setlist.moreActions': 'Más acciones de la lista',
  'setlist.startPerformance': 'Modo escenario',
  'setlist.check.local': 'En este dispositivo: {usable} de {total}',
  'setlist.check.missing': 'Faltantes: {count}',
  'setlist.check.archived': 'Archivadas, aún disponibles: {count}',
  'setlist.check.unknown': 'Sin duración: {count}',
  'setlist.check.synced': 'Última sincronización de la biblioteca: {date}',
  'setlist.check.noSync': 'Sincronización de la biblioteca: sin registro',
  'setlist.check.review': 'Entradas para revisar',
  'setlist.check.missingRow': 'Falta el arreglo',
  'setlist.check.untimed': 'Sin duración',
  'setlist.check.none':
    'No hay entradas disponibles. Elige otro arreglo o agrega una canción para empezar.',
  'setlist.check.opener':
    'Falta el primer arreglo. Las entradas faltantes conservan su lugar: empieza en la canción 1 o desde otra canción abajo.',
  'setlist.check.order': 'Los arreglos que faltan conservan su lugar en la lista.',
  'setlist.check.start': 'Empezar en la canción {n}',
  'setlist.check.changed': 'Esta lista cambió. Revisa las entradas antes de empezar.',
  'setlist.check.unavailable':
    'No se pudo revisar esta lista en este dispositivo. Intenta de nuevo antes de empezar.',
  'setlist.addSong': 'Agregar canción',
  'setlist.editDetails': 'Editar detalles',
  'setlist.duplicate': 'Duplicar lista',
  'setlist.archive': 'Archivar lista',
  'setlist.restore': 'Restaurar lista',
  'setlist.delete': 'Eliminar lista',
  'setlist.exportBundle': 'Exportar paquete de lista',
  'setlist.exportNote':
    'Exporta esta lista y sus cifrados como un paquete portátil. No es un respaldo completo de tu biblioteca.',
  'setlist.exportNoteWithMissing.one':
    'Exporta esta lista como paquete portátil, no como respaldo completo. 1 entrada faltante no incluye archivo de cifrado.',
  'setlist.exportNoteWithMissing.other':
    'Exporta esta lista como paquete portátil, no como respaldo completo. {count} entradas faltantes no incluyen archivo de cifrado.',
  'setlist.exportTooLarge': 'Esta lista es demasiado grande para exportarla en un solo paquete.',
  'setlist.exportInvalidText':
    'Se detuvo la exportación porque un cifrado de esta lista contiene texto no válido o ilegible. No se exportó ningún paquete. Corrige el cifrado y vuelve a exportar.',
  'setlist.copySuffix': '(copia)',
  'setlist.importedSuffix': '(importada)',
  'setlist.archivedBadge': 'Archivada',
  'setlist.emptyEntries':
    'Aún no hay canciones en esta lista. Agrega canciones de tu biblioteca para armar el orden.',
  'setlist.confirmDelete.title': '¿Eliminar “{name}”?',
  'setlist.confirmDelete.body':
    'Tus canciones y arreglos permanecen en tu biblioteca. Solo se quitará esta lista y su orden.',
  'setlist.unnamedArrangement': 'Arreglo sin título',

  'setlist.entry.songNumber': 'Canción {n}',
  'setlist.entry.arrangement': 'Arreglo',
  'setlist.entry.key': 'Tonalidad para esta lista',
  'setlist.entry.keyOriginal': 'Original ({key})',
  'setlist.entry.keyOriginalUnset': 'Tonalidad original',
  'setlist.entry.capo': 'Capo',
  'setlist.entry.capoNone': 'Sin capo',
  'setlist.entry.capoFret': 'Capo {fret}',
  'setlist.entry.notes': 'Notas para tocar',
  'setlist.entry.notesPlaceholder': 'Intro, transiciones o indicaciones para esta lista',
  'setlist.entry.performFromHere': 'Empezar aquí',
  'setlist.entry.control': '{action}: “{title}”, posición {n}',
  'setlist.entry.actions': 'Mover o quitar',
  'setlist.entry.drag': 'Arrastra para cambiar el orden o pulsa para mover o quitar',
  'setlist.entry.up': 'Subir',
  'setlist.entry.down': 'Bajar',
  'setlist.entry.moved': 'Se movió “{title}” de la posición {from} a la {to}.',
  'setlist.entry.removed': 'Se quitó “{title}” de la posición {n}.',
  'setlist.entry.changed':
    'Esta lista cambió y se canceló esa acción. Revisa la lista y vuelve a intentarlo.',
  'setlist.entry.confirmTitle': '¿Quitar “{title}” (posición {n}) de esta lista?',
  'setlist.entry.confirmBody':
    'No se borrarán canciones ni arreglos de tu biblioteca. Solo se quitará esta entrada de la lista, incluidos sus ajustes y notas para tocar. No se puede deshacer.',
  'setlist.entry.remove': 'Quitar de la lista',
  'setlist.entry.pickAnother': 'Elegir otro arreglo',
  'setlist.entry.restoreSong': 'Restaurar canción',
  'setlist.entry.archivedNotice':
    'Esta canción está archivada en tu biblioteca. Restáurala, elige otro arreglo o déjala así.',
  'setlist.entry.saveNotes': 'Guardar notas',
  'setlist.entry.editOverrides': 'Editar',
  'setlist.notes.removeHold':
    'No puedes quitar esta entrada ni eliminar la lista mientras estas notas estén sin guardar.',
  'setlist.notes.conflict':
    'Estas notas cambiaron en otro lugar, pero tu borrador sigue aquí. Compara las dos versiones antes de elegir una.',
  'setlist.notes.draft': 'Tus notas sin guardar',
  'setlist.notes.stored': 'Notas guardadas en este dispositivo',
  'setlist.notes.empty': 'Sin notas',
  'setlist.notes.keepStored': 'Conservar versión guardada',
  'setlist.notes.replace': 'Reemplazar con mis notas',
  'setlist.notes.failed':
    'Tus notas siguen aquí, pero no se pudieron guardar. Intenta de nuevo o copia el texto.',
  'setlist.notes.full':
    'Este dispositivo tiene poco espacio disponible, así que estas notas no se guardaron. Libera espacio e intenta de nuevo, o copia el texto.',
  'setlist.notes.unavailable':
    'No se pudieron guardar estas notas aquí. Copia el texto antes de descartarlas o salir.',
  'setlist.notes.removed':
    'Esta entrada ya no está en la lista. Copia tus notas sin guardar antes de descartarlas.',
  'setlist.notes.removedEmpty': 'Se quitó esta entrada antes de que se pudiera guardar tu cambio.',
  'setlist.notes.review': 'Algunas notas no se han guardado. Revísalas e intenta de nuevo.',
  'setlist.notes.retryLeave': 'Intentar guardar de nuevo',
  'setlist.notes.leaveTitle': '¿Salir con notas sin guardar?',
  'setlist.notes.leaveBody':
    'Tus últimas notas no se han guardado. Quédate para revisarlas o descarta todas las notas sin guardar de esta lista y sal.',
  'setlist.notes.stay': 'Quedarme y revisar',
  'setlist.notes.discardLeave': 'Descartar y salir',

  'setlist.picker.addTitle': 'Agregar una canción a esta lista',
  'setlist.picker.replaceTitle': 'Elegir otro arreglo',
  'setlist.picker.description': 'Elige una canción y un arreglo de tu cancionero.',
  'setlist.picker.searchPlaceholder': 'Buscar por título, letra o tonalidad',
  'setlist.picker.includeDrafts': 'Incluir borradores',
  'setlist.picker.empty': 'No hay canciones coincidentes con cifrado disponible.',
  'setlist.picker.add': 'Agregar',
  'setlist.picker.choose': 'Usar arreglo',

  'setlist.import.title': 'Importar lista',
  'setlist.import.description':
    'Elige un paquete de lista de Alabaster (.zip) o una exportación de Setlist Helper (.csv, .html) para revisar las canciones antes de importar.',
  'setlist.import.chooseFile': 'Elige un archivo .zip, .csv o .html',
  'setlist.import.reading': 'Revisando archivo de lista…',
  'setlist.import.entryCount.one': '1 entrada',
  'setlist.import.entryCount.other': '{count} entradas',
  'setlist.import.chartCount.one': '1 cifrado',
  'setlist.import.chartCount.other': '{count} cifrados',
  'setlist.import.copyNotice':
    'Esta lista ya está en tu cancionero, así que se agregará como una copia aparte.',
  'setlist.import.missingNotice.one':
    '1 entrada no tiene cifrado en este paquete y aparecerá como faltante hasta que elijas un arreglo o la quites.',
  'setlist.import.missingNotice.other':
    '{count} entradas no tienen cifrado en este paquete y aparecerán como faltantes hasta que elijas un arreglo o las quites.',
  'setlist.import.status.reuse': 'Coincide con tu cancionero',
  'setlist.import.status.attach': 'Agrega arreglo a canción existente',
  'setlist.import.status.new': 'Canción nueva',
  'setlist.import.status.conflict': 'Difiere de la versión en tu cancionero',
  'setlist.import.choice.new': 'Importar como arreglo nuevo',
  'setlist.import.choice.existing': 'Usar arreglo existente',
  'setlist.import.confirm': 'Importar lista',
  'setlist.import.stale':
    'Tu cancionero cambió mientras esta vista previa estaba abierta, así que aún no se importó nada. Revisa el resumen actualizado antes de importar.',
  'setlist.import.error.notZip': 'Elige un paquete de lista .zip.',
  'setlist.import.error.tooLarge':
    'Este archivo es demasiado grande para importarlo con seguridad.',
  'setlist.import.error.invalid':
    'No se pudo leer este archivo. Tu cancionero actual no ha cambiado.',

  'action.perform': 'Tocar',
  'perform.title': 'Modo escenario',
  'perform.exit': 'Salir del escenario',
  'perform.backToLibrary': 'Volver a la biblioteca',
  'perform.backToSetlist': 'Volver a la lista',
  'perform.position': '{current} de {total}',
  'perform.previous': 'Canción anterior',
  'perform.next': 'Siguiente canción',
  'perform.pageUp': 'Página anterior',
  'perform.pageDown': 'Página siguiente',
  'perform.songJump': 'Orden de la lista',
  'perform.songJumpDescription': 'Salta directamente a cualquier canción de esta lista.',
  'perform.display': 'Pantalla',
  'perform.displayDescription': 'Se guarda solo en este dispositivo. Tus cifrados no cambian.',
  'perform.settings': 'Ajustes',
  'perform.settings.chartTab': 'Cifrado',
  'perform.settings.arrangement': 'Arreglo',
  'perform.settings.keyHeader': 'Tonalidad',
  'perform.settings.keyOriginalTempo': 'Original ({key}) · {bpm} BPM',
  'perform.settings.openChart': '{summary} — Ajustes del cifrado',
  'keyPicker.group': 'Tonalidad',
  'keyPicker.flat': 'Bemol',
  'keyPicker.sharp': 'Sostenido',
  'keyPicker.major': 'Mayor',
  'keyPicker.minor': 'Menor',
  'keyPicker.mode': 'Modo',
  'keyPicker.resetOriginal': 'Original ({key})',
  'keyPicker.clear': 'Quitar tonalidad',
  'capoPicker.group': 'Posición del capo',
  'capoPicker.fretWithShape': 'Capo {fret} — posiciones en {shape}',
  'setlist.entry.capoFretWithShape': 'Capo {fret} ({shape})',
  'perform.fontSize': 'Tamaño de texto',
  'perform.fontSizeValue': '{size} px',
  'perform.decreaseFont': 'Texto más pequeño',
  'perform.increaseFont': 'Texto más grande',
  'perform.lineSpacing': 'Interlineado',
  'perform.spacing.compact': 'Compacto',
  'perform.spacing.normal': 'Normal',
  'perform.spacing.relaxed': 'Amplio',
  'perform.chordColor': 'Color de acordes',
  'perform.chordColor.default': 'Neutro',
  'perform.chordColor.accent': 'Cálido',
  'perform.chordColor.highContrast': 'Alto contraste',
  'perform.contrast': 'Contraste',
  'perform.contrast.standard': 'Estándar',
  'perform.contrast.high': 'Alto',
  'perform.theme': 'Tema',
  'perform.theme.system': 'Sistema',
  'perform.theme.light': 'Claro',
  'perform.theme.dark': 'Oscuro',
  'perform.viewMode': 'Contenido del cifrado',
  'perform.viewMode.chords': 'Acordes y letra',
  'perform.viewMode.lyrics': 'Solo letra',
  'perform.layout': 'Diseño',
  'perform.layout.sheets': 'Hojas',
  'perform.layout.scroll': 'Desplazamiento',
  'perform.sheet.previous': 'Hoja anterior',
  'perform.sheet.next': 'Hoja siguiente',
  'perform.sheet.pagination': 'Hojas de la canción',
  'perform.sheet.indicator': 'Hoja {current} de {total}',
  'perform.sheet.goTo': 'Ir a la hoja {number} de {total}',
  'perform.swipeNav': 'Deslizar a izquierda o derecha para cambiar de canción',
  'perform.swipeNavSheets': 'Deslizar a izquierda o derecha para pasar hojas y cambiar de canción',
  'perform.autoScroll': 'Desplazamiento automático',
  'perform.autoScroll.start': 'Iniciar desplazamiento',
  'perform.autoScroll.pause': 'Pausar desplazamiento',
  'perform.autoScroll.reset': 'Volver arriba',
  'perform.autoScroll.speedValue': 'Velocidad {speed}',
  'perform.autoScroll.slower': 'Más lento',
  'perform.autoScroll.faster': 'Más rápido',
  'perform.transposeDown': 'Bajar medio tono',
  'perform.transposeUp': 'Subir medio tono',
  'perform.shapeKey': 'Posiciones en {key}',
  'perform.halfStepShift.one': '{delta} semitono',
  'perform.halfStepShift.other': '{delta} semitonos',
  'perform.resetKeyCapo': 'Restablecer',
  'perform.applyToSetlist': 'Guardar en esta entrada de la lista',
  'perform.appliedToSetlist': 'Actualizado para esta entrada de la lista.',
  'perform.saveAsArrangement': 'Guardar como nuevo arreglo',
  'perform.saveAsArrangementDescription':
    'Crea un nuevo arreglo transpuesto sin cambiar el original. El capo sigue siendo solo visual.',
  'perform.saveAsArrangementNoTranspose':
    'Transpón primero la tonalidad real para guardar un arreglo transpuesto. El capo sigue siendo solo visual.',
  'perform.saveAsArrangementName': 'Nombre del nuevo arreglo',
  'perform.saveAsArrangementConfirm': 'Guardar arreglo',
  'perform.savedArrangement': 'Guardado como “{name}”.',
  'perform.modeMismatchNotice':
    'La tonalidad guardada en esta lista ya no coincide con el modo mayor o menor del cifrado, así que los acordes se movieron por semitonos.',
  'perform.keylessNotice':
    'Este cifrado aún no tiene tonalidad. Usa los botones de semitono para transponer al tocar.',
  'perform.archivedNotice': 'Esta canción está archivada en tu biblioteca.',
  'perform.emptySetlist': 'Esta lista aún no tiene canciones.',
  'perform.notReady': 'Tu cancionero aún no está listo en este dispositivo.',
  'perform.notFound': 'Este cifrado no está disponible en tu cancionero.',
  'perform.dismissNotice': 'Cerrar aviso',

  'perform.saveRefused.unreadable':
    'Parte de este cifrado no se pudo leer con claridad, así que no se puede guardar transpuesto automáticamente.',
  'perform.saveRefused.unclosedBlock':
    'Una sección o bloque de este cifrado no está cerrado, así que no se puede guardar transpuesto automáticamente.',
  'perform.saveRefused.ambiguousChord':
    'Uno de los acordes transpuestos se leería de forma ambigua, así que no se guardó nada.',
  'perform.saveRefused.transposeInstruction':
    'Este cifrado incluye una instrucción de transposición, así que no se puede guardar transpuesto automáticamente.',
  'perform.saveRefused.chordGrid':
    'Este cifrado incluye una cuadrícula de acordes que no se puede guardar transpuesta automáticamente.',
  'perform.saveRefused.conditionalKey':
    'Este cifrado usa una tonalidad condicional que no se puede guardar transpuesta automáticamente.',
  'perform.saveRefused.invalidKey':
    'La línea de tonalidad de este cifrado no se pudo leer, así que no se puede guardar transpuesto automáticamente.',
  'perform.saveRefused.noKey':
    'Este cifrado no tiene tonalidad definida, así que no se puede guardar en una tonalidad específica.',
  'perform.saveRefused.modeMismatch':
    'La tonalidad elegida no coincide con el modo mayor o menor de este cifrado, así que no se guardó nada.',

  'account.pendingDeletion':
    'Terminando de limpiar un cancionero eliminado en este dispositivo. Cierra cualquier otra pestaña abierta de Alabaster Notes para completar el proceso.',
  'account.removedPaused':
    'Se quitó el cancionero de este dispositivo. Inicia sesión cuando quieras volver a traer un cancionero.',

  // Slice C2: respaldo, restauración, cierre de sesión y borrado local.
  'action.signOut': 'Cerrar sesión',
  'action.retryRemoval': 'Reintentar borrado',
  'backup.heading': 'Respaldo y restauración',
  'backup.exportAction': 'Exportar respaldo completo',
  'backup.partialAction': 'Exportar respaldo parcial',
  'backup.partialFirst': 'Exportar respaldo parcial primero',
  'backup.partialWarning':
    'Este respaldo parcial no incluye los elementos o cambios recientes que no se pudieron verificar. No actualizará la fecha del último respaldo completo.',
  'backup.partialRemove':
    'Quitar los datos locales borrará la copia de tu biblioteca en este dispositivo. El respaldo que exportes aquí no incluirá los elementos ni los cambios sin verificar. Cancela para conservarlos en este dispositivo.',
  'backup.partialReplace':
    'El respaldo que exportes aquí no incluirá los elementos ni los cambios sin verificar. Reemplazar tu cancionero podría sobrescribirlos o borrarlos. Cancela para conservarlos en este dispositivo.',
  'backup.partialReady':
    'El respaldo parcial “{name}” está listo. No incluye los elementos ni los cambios sin verificar.',
  'backup.partialHanded':
    'Alabaster Notes entregó el respaldo parcial “{name}” a tu navegador. La fecha del último respaldo completo no cambió.',
  'backup.exportNote':
    'Incluye todas las canciones, arreglos, listas, etiquetas y ajustes de pantalla. Nunca incluye credenciales de acceso.',
  'backup.restoreAction': 'Restaurar desde respaldo…',
  'backup.copySuffix': '(del respaldo)',
  'backup.draftSuffix': '(borrador del respaldo)',
  'backup.error.fullUnavailable':
    'Respaldo completo no disponible: algunos elementos superan el límite o no son compatibles. Tus cambios locales siguen intactos y la fecha del último respaldo no cambió.',
  'backup.archived.heading': 'Conflictos de sincronización en este respaldo',
  'backup.archived.guidance':
    'Revisa por separado las versiones archivadas. Cuando estén disponibles, elige si quieres recuperar versiones adicionales. Las copias de canciones y listas solo conservan sus detalles, sin arreglos ni entradas. Los arreglos se guardan en borradores nuevos y las etiquetas por separado. No se vuelven a aplicar eliminaciones anteriores, cambios de vínculos ni acciones de sincronización antiguas. Lo que recuperes se guarda como trabajo nuevo y puede sincronizarse.',
  'backup.archived.protected':
    'Esta etiqueta opcional está protegida por cambios pendientes o un conflicto. Queda en el archivo de respaldo y los demás cambios pueden continuar.',
  'backup.restore.protectedTags':
    'Hay cambios de etiquetas o vínculos que requieren revisión, así que esta restauración no puede continuar ahora mismo. Selecciona Cancelar, sincroniza tus dispositivos y resuelve cualquier conflicto. Luego vuelve a abrir el respaldo (.zip) para ver una nueva vista previa y comprobar qué se puede restaurar.',
  'backup.archived.evidence':
    'Los registros de sincronización archivados de este respaldo se conservan por separado en este dispositivo y no se aplican como cambios de sincronización.',
  'backup.archived.prior': 'Versión anterior',
  'backup.archived.desired': 'Versión local prevista',
  'backup.archived.alternative': 'Otra versión observada',
  'backup.archived.unavailable': 'Contenido no disponible',
  'backup.archived.include.one': 'Recuperar también 1 versión en conflicto',
  'backup.archived.include.other': 'Recuperar también {count} versiones en conflicto',
  'backup.archived.none': 'No hay otras versiones para recuperar',
  'backup.archived.local': 'Dispositivo que exportó',
  'backup.archived.remote': 'Otro dispositivo al exportar',
  'backup.archived.previous': 'Anterior',
  'backup.archived.next': 'Siguiente',
  'backup.archived.different': 'Diferente',
  'backup.archived.missing': 'Faltante',
  'backup.archived.createdAt': 'Registrado',
  'backup.archived.savedArrangementName': 'Nombre guardado del arreglo',
  'backup.archived.savedSongTitle': 'Título guardado de la canción',
  'backup.archived.recoveredSuffix': '(recuperado)',
  'backup.archived.open': 'Sin resolver en este dispositivo',
  'backup.archived.resolved': 'Resuelto en este dispositivo',
  'backup.archived.noChanges': 'Sin cambios',
  'backup.archived.exportError':
    'Un conflicto de sincronización no se puede guardar con seguridad en un respaldo. Resuelve primero tus conflictos de sincronización e intenta exportar de nuevo.',
  'backup.archived.textError':
    'Un cifrado o borrador contiene texto no válido que no se puede guardar en un respaldo. Revisa y corrige el texto antes de intentarlo de nuevo.',
  'backup.archived.included': 'En la biblioteca o restauración',
  'backup.archived.ordinaryCopy': 'Se copia en la restauración normal',
  'backup.archived.keptExisting': 'Se conserva la versión existente',
  'backup.archived.skippedDeleted': 'Omitida — se mantiene eliminada',
  'backup.archived.deleted': 'Eliminada — nada que recuperar',
  'backup.archived.relationship': 'Los vínculos siguen solo la restauración normal',
  'backup.archived.reserved':
    'Un conflicto de sincronización sin resolver puede usar esta etiqueta; queda en el respaldo',
  'backup.archived.spelling':
    'Hay una etiqueta equivalente en tu biblioteca o en esta selección; esta escritura queda en el respaldo',
  'backup.archived.skipped': 'Sin seleccionar',
  'backup.archived.duplicate': 'Igual que otra versión seleccionada',
  'backup.archived.copy': 'Nueva copia independiente',
  'backup.archived.draft': 'Arreglo en un borrador nuevo',
  'backup.error.duplicateTagLinks':
    'Se detuvo la exportación del respaldo completo porque la misma etiqueta está vinculada a una canción más de una vez, algo que puede ocurrir después de sincronizar. No se exportó ningún respaldo. Abre Ajustes → Revisar catálogo → Vínculos de etiquetas duplicados, revisa cada par afectado, elige Conservar un vínculo y vuelve a intentar la exportación.',
  'backup.error.duplicateTags':
    'Se detuvo la exportación del respaldo completo porque tu cancionero tiene etiquetas con nombres duplicados, algo que puede ocurrir después de sincronizar. No se exportó ningún respaldo. Abre Ajustes → Revisar catálogo → Nombres de etiquetas, revisa primero los grupos marcados como “Duplicado — bloquea el respaldo completo”, luego elige Unificar solo en esos grupos y vuelve a intentarlo.',
  'backup.error.draftTooLarge':
    'Un borrador sin guardar es demasiado grande para un respaldo completo. Guárdalo o recórtalo primero, o exporta una copia de ese cifrado.',
  'backup.restore.title': 'Restaurar desde respaldo',
  'backup.restore.description':
    'Elige un respaldo de Alabaster Notes (.zip) para revisar su contenido antes de cambiar nada en este dispositivo.',
  'backup.restore.chooseFile': 'Elegir archivo de respaldo',
  'backup.restore.chooseAnother': 'Elegir otro respaldo',
  'backup.restore.exportedDate': 'Respaldo exportado: {date}',
  'backup.restore.counts':
    '{songs} canciones, {arrangements} arreglos, {setlists} listas y {tags} etiquetas.',
  'backup.restore.modeLabel': 'Cómo restaurar',
  'backup.restore.mode.merge': 'Combinar con el cancionero',
  'backup.restore.mode.replace': 'Reemplazar cancionero',
  'backup.restore.replaceWarningTitle': 'Esto reemplazará el cancionero en este dispositivo.',
  'backup.restore.replaceWarningBody':
    'Tus {songs} canciones, {arrangements} arreglos, {setlists} listas y {tags} etiquetas actuales se reemplazarán con este respaldo. Los elementos que no estén en el respaldo se eliminarán.',
  'backup.restore.replaceUnsynced.one':
    'También tienes 1 cambio en este dispositivo que aún no se ha sincronizado.',
  'backup.restore.replaceUnsynced.other':
    'También tienes {count} cambios en este dispositivo que aún no se han sincronizado.',
  'backup.restore.conflictsLabel.one':
    '1 elemento ya existe con contenido diferente. Elige qué conservar:',
  'backup.restore.conflictsLabel.other':
    '{count} elementos ya existen con contenido diferente. Elige qué conservar:',
  'backup.restore.showAllConflicts': 'Mostrar los {count} elementos con diferencias',
  'backup.restore.showFewerConflicts': 'Mostrar menos elementos con diferencias',
  'backup.restore.conflict.keepBoth': 'Conservar existentes y agregar copias del respaldo',
  'backup.restore.conflict.keepExisting': 'Conservar los elementos existentes en este dispositivo',
  'backup.restore.conflict.replaceExisting': 'Reemplazar los elementos existentes con el respaldo',
  'backup.restore.includePreferences': 'Restaurar también ajustes de pantalla e instrumento',
  'backup.restore.includeUnresolved.one': 'Importar también 1 borrador sin guardar aparte',
  'backup.restore.includeUnresolved.other':
    'Importar también {count} borradores sin guardar aparte',
  'backup.restore.effectSummary':
    'Vista previa: {added} por agregar, {updated} por actualizar, {removed} por quitar.',
  'backup.restore.effectDetail':
    'Canciones: +{songsAdded} / ~{songsUpdated} / -{songsRemoved} · Arreglos: +{arrAdded} / ~{arrUpdated} / -{arrRemoved} · Listas: +{setlistsAdded} / ~{setlistsUpdated} / -{setlistsRemoved} · Entradas de listas: +{entriesAdded} / ~{entriesUpdated} / -{entriesRemoved} · Etiquetas: +{tagsAdded} / ~{tagsUpdated} / -{tagsRemoved} · Vínculos de etiquetas: +{linksAdded} / -{linksRemoved}',
  'backup.restore.confirm': 'Restaurar respaldo',
  'backup.restore.confirmReplace': 'Reemplazar cancionero',
  'backup.restore.tagConflict':
    'Con un conflicto de etiquetas sin resolver en este dispositivo, restaurar esta selección podría provocar nombres de etiquetas duplicados (incluso si luego eliges Guardar como copia nueva). Toda esta selección de restauración está bloqueada. Resuelve primero cualquier conflicto de etiquetas y vuelve a revisar la restauración.',
  'backup.restore.duplicateTags':
    'Reemplazar cancionero no está disponible porque este dispositivo tiene etiquetas con nombres duplicados. Selecciona Cancelar, abre Ajustes → Revisar catálogo → Nombres de etiquetas y elige Unificar solo en los grupos marcados como “Duplicado — bloquea el respaldo completo”. Luego vuelve a abrir el respaldo para ver una nueva vista previa.',
  'backup.restore.duplicateTagLinks':
    'Reemplazar cancionero no está disponible porque la misma etiqueta está vinculada a una canción más de una vez en este dispositivo. Selecciona Cancelar, abre Ajustes → Revisar catálogo → Vínculos de etiquetas duplicados y elige Conservar un vínculo en cada par afectado. Luego vuelve a abrir el respaldo para ver una nueva vista previa.',
  'backup.restore.tagIdentityConflict':
    'Reemplazar cancionero no está disponible porque este respaldo contiene otra etiqueta con un nombre equivalente que reemplazaría la etiqueta existente “{tag}” en este dispositivo. Prueba Combinar con el cancionero para conservar la etiqueta existente, o selecciona Cancelar.',
  'backup.restore.pendingTagDelete':
    'Este respaldo no se puede restaurar porque una eliminación sin sincronizar de la etiqueta “{tag}” en este dispositivo entra en conflicto con la restauración. Selecciona Cancelar, sincroniza tus dispositivos y resuelve cualquier conflicto. Luego vuelve a abrir el respaldo para ver una nueva vista previa.',
  'backup.restore.pendingLinkDelete':
    'Este respaldo no se puede restaurar porque un cambio sin sincronizar que quitó la etiqueta “{tag}” de una canción en este dispositivo entra en conflicto con la restauración. Selecciona Cancelar, sincroniza tus dispositivos y resuelve cualquier conflicto. Luego vuelve a abrir el respaldo para ver una nueva vista previa.',
  'backup.restore.staleNoChanges':
    'Tu cancionero cambió mientras esta vista previa estaba abierta. No se restauró nada y el resumen actualizado no muestra cambios por aplicar. Revísalo o selecciona Listo.',
  'backup.restore.stalePreview':
    'Tu cancionero cambió mientras esta vista previa estaba abierta. Revisa el resumen actualizado y confirma de nuevo.',
  'backup.restore.error.setlistBundle':
    'Este archivo es un paquete de lista, no un respaldo completo. Abre Listas para importarlo allí.',
  'backup.restore.error.chartsExport':
    'Este archivo es un conjunto de cifrados exportados, no un respaldo completo. Abre Importar cifrados para importarlos.',
  'backup.restore.error.unsupportedVersion':
    'Este respaldo se creó con una versión más reciente de Alabaster Notes. Actualiza la aplicación antes de restaurarlo.',
  'backup.restore.error.notZip': 'Elige un archivo de respaldo terminado en .zip.',
  'backup.restore.error.tooLarge':
    'Este archivo de respaldo es más grande de lo que Alabaster Notes puede abrir.',

  'account.signOut.title': '¿Cerrar sesión en este navegador?',
  'account.signOut.offline': 'Conéctate a internet para cerrar tu sesión en línea.',
  'account.remove.title': '¿Quitar los datos locales de este dispositivo?',
  'account.remove.cleanBody':
    'Esto borra la copia local del cancionero de {email} en este navegador. Puedes volver a iniciar sesión cuando quieras para traerlo de vuelta.',
  'account.remove.unreadable':
    'Alabaster Notes no pudo comprobar si este dispositivo tiene cambios sin sincronizar. Intenta de nuevo antes de quitar los datos locales.',
  'account.remove.unsavedChart':
    '“{title}” tiene cambios que no se pudieron guardar. Exporta una copia antes de quitar los datos locales para conservarlos.',
  'account.remove.conflictChart':
    '“{title}” cambió en otra ventana. Exporta una copia antes de quitar los datos locales para conservar tu versión.',
  'account.remove.recoveriesNote.one':
    'También tienes 1 borrador recuperado sin guardar en esta pestaña que se perderá.',
  'account.remove.recoveriesNote.other':
    'También tienes {count} borradores recuperados sin guardar en esta pestaña que se perderán.',
  'account.remove.dirtyFormsNote':
    'Tienes cambios sin guardar abiertos en un formulario que se perderán.',
  'account.remove.exportCopyHint':
    'Usa Exportar una copia abajo para guardar cualquier cifrado demasiado grande antes de quitar los datos locales.',
  'account.remove.done': 'Se quitaron los datos locales de este dispositivo.',
  'account.remove.error.performing':
    'Sal del Modo escenario en todas las pestañas abiertas antes de quitar los datos locales.',
  'account.remove.error.otherTabs':
    'Cierra todas las demás pestañas de Alabaster Notes antes de quitar los datos locales para que nada se borre sin verlo.',
  'account.remove.error.locksUnavailable':
    'Este navegador no puede comprobar si hay otras pestañas abiertas, así que no se quitaron los datos locales. Borra los datos de este sitio en los ajustes del navegador o usa un navegador compatible.',
  'account.remove.error.blocked':
    'Se desconectó el cancionero de este dispositivo, pero otra pestaña sigue usando el almacenamiento local. Cierra las demás pestañas y elige Reintentar borrado.',
  'account.remove.error.failed':
    'No se pudieron quitar los datos locales ahora mismo. Intenta de nuevo en un momento.',
  'account.remove.error.changed':
    'Tu cancionero cambió mientras este cuadro estaba abierto. Revisa los detalles actualizados y confirma de nuevo.',
  'account.remove.error.notRemoved':
    'La cuenta activa cambió antes de empezar el borrado. No se borró nada.',

  // Slice C3: sincronización incremental y conflictos.
  'sync.heading': 'Sincronización',
  'sync.retained.label': 'Conservado en este dispositivo (inactivo, sin sincronizar)',
  'sync.resolution.verified': 'Resolución verificada',
  'sync.resolution.pending': 'Resolución guardada en este dispositivo — pendiente de sincronizar',
  'sync.protected.heading': 'Versiones protegidas tras restaurar',
  'sync.protected.body':
    'Tras restaurar un respaldo, este dispositivo conserva estas versiones para que las revises si los cambios entrantes difieren. Los cambios posteriores también pueden requerir revisión. Esta protección no se sincroniza con otros dispositivos.',
  'sync.protected.count.one': '1 versión protegida',
  'sync.protected.count.other': '{count} versiones protegidas',
  'sync.protected.scope.merge': 'Al combinar un respaldo',
  'sync.protected.scope.replace': 'Al reemplazar tu cancionero',
  'sync.protected.protectedAt': 'Protegido: {date}',
  'sync.protected.status.diverged': 'Difiere de la versión actual o sincronizada',
  'sync.protected.status.matches': 'Coincide con la versión actual en este dispositivo',
  'sync.protected.inspectAction': 'Revisar versiones protegidas',
  'sync.protected.inspectItem': 'Revisar versiones protegidas de “{title}”',
  'sync.protected.listLabel': 'Versiones protegidas localmente tras restaurar',
  'sync.protected.empty': 'No hay versiones protegidas actualmente en este dispositivo.',
  'sync.protected.releaseAction': 'Dejar de proteger',
  'sync.protected.releaseItemLabel': 'Dejar de proteger “{title}”',
  'sync.protected.releaseTitle.one': '¿Dejar de proteger 1 versión en este dispositivo?',
  'sync.protected.releaseTitle.other': '¿Dejar de proteger {count} versiones en este dispositivo?',
  'sync.protected.releaseBody':
    'Esto quita la protección local en este dispositivo para que futuros cambios puedan aplicarse sin esta comprobación. No elige una versión entrante, no borra ningún elemento actual, no resuelve conflictos ni cancela tus ediciones.',
  'sync.protected.releaseCancel': 'Seguir protegiendo',
  'sync.protected.released.one':
    'Se quitó la protección local de 1 versión en este dispositivo. No se cambió ningún elemento actual y futuros cambios podrán aplicarse sin esta comprobación.',
  'sync.protected.released.other':
    'Se quitó la protección local de {count} versiones en este dispositivo. No se cambió ningún elemento actual y futuros cambios podrán aplicarse sin esta comprobación.',
  'sync.protected.releaseChanged':
    'Tu cancionero cambió mientras revisabas esto. Revisa la lista actualizada antes de dejar de proteger.',
  'sync.protected.releaseFailed':
    'No se pudo actualizar la protección local ahora mismo. Intenta de nuevo en un momento.',
  'sync.conflict.historyHeadline': 'Se registraron varias versiones de “{title}”.',
  'sync.conflict.historyWarning':
    'Revisa abajo las versiones anteriores registradas antes de elegir. Nada se quita de inmediato. Una vez que tu elección se verifique en línea, estas versiones dejarán de aparecer en la comparación.',
  'sync.conflict.historyCount.one': '1 versión anterior registrada',
  'sync.conflict.historyCount.other': '{count} versiones anteriores registradas',
  'sync.conflict.historyRegionLabel': 'Versiones anteriores registradas',
  'sync.conflict.historyVersionLabel': 'Versión anterior {index}',
  'sync.conflict.equalHeadline':
    'Ambas versiones muestran el mismo contenido, pero las dos opciones funcionan de forma distinta.',
  'sync.conflict.equalBody':
    'Conservar la versión de este dispositivo pide registrar que la conservaste. Si se verifica en línea, las ediciones o eliminaciones anteriores desactualizadas no podrán aplicarse sin cambios. Elegir la versión sincronizada la acepta sin esa protección.',
  'sync.conflict.equalKeepThisHint':
    'Pide registrar que conservas esta versión para que ediciones o eliminaciones anteriores desactualizadas no puedan aplicarse sin cambios si se verifica en línea.',
  'sync.conflict.equalKeepOtherHint': 'Acepta la versión sincronizada actual sin esa protección.',
  'sync.syncing': 'Sincronizando cambios…',
  'sync.pending.one': '1 cambio esperando sincronizarse.',
  'sync.pending.other': '{count} cambios esperando sincronizarse.',
  'sync.pullingMore': 'Hay más cambios esperando terminar de descargarse.',
  'sync.lastSynced': 'Última sincronización: {date}',
  'sync.neverSynced': 'Aún sin sincronizar',
  'sync.device': 'Este dispositivo: {label}',
  'sync.error.server':
    'Tus cambios siguen seguros en este dispositivo, pero no se pudo terminar de sincronizar ahora mismo. Intenta de nuevo pronto.',
  'sync.error.validation':
    'Algunos cambios no pudieron aceptarse en línea. Ábrelos abajo para ajustarlos o descartarlos y que la sincronización pueda continuar.',
  'sync.error.locksUnavailable':
    'La protección entre pestañas no está disponible en este navegador, así que la sincronización automática está en pausa. Exporta un respaldo para mantener una copia segura.',
  'sync.error.failedItems':
    'Algunos cambios no se pudieron sincronizar. Revísalos abajo para reintentar, editar o descartar.',
  'sync.error.storageFullBackup': 'Ir a Respaldo y restauración',
  'sync.rejected.heading': 'Cambios que no se pudieron sincronizar',
  'sync.rejected.item': '{kind} “{title}” no se pudo sincronizar.',
  'sync.rejected.actionFailed':
    'Ese cambio no se pudo actualizar ahora mismo. Intenta de nuevo en un momento.',
  'sync.rejected.discardTitle': '¿Descartar cambios sin sincronizar?',
  'sync.rejected.discardBodySynced':
    'Se quitarán todos los cambios locales pendientes de este elemento y se reemplazará con la última versión sincronizada en la próxima sincronización.',
  'sync.rejected.discardBodyLocal':
    'Este elemento sin sincronizar —y cualquier elemento local dentro de él— se quitará de este dispositivo para que el resto de tu cancionero siga sincronizándose.',

  'sync.entity.song': 'Canción',
  'sync.entity.arrangement': 'Arreglo',
  'sync.entity.setlist': 'Lista',
  'sync.entity.setlistEntry': 'Canción de la lista',
  'sync.entity.tag': 'Etiqueta',
  'sync.entity.songTag': 'Etiqueta de canción',

  'sync.field.title': 'Título',
  'sync.field.alternateTitle': 'Título alternativo',
  'sync.field.language': 'Idioma',
  'sync.field.sourceReference': 'Origen',
  'sync.field.notes': 'Notas',
  'sync.field.isFavorite': 'Favorita',
  'sync.field.isDraft': 'Borrador',
  'sync.field.isArchived': 'Archivada',
  'sync.field.arrangement': 'Arreglo',
  'sync.field.chart': 'Cifrado',
  'sync.field.name': 'Nombre',
  'sync.field.date': 'Fecha',
  'sync.field.order': 'Orden',
  'sync.field.keyOverride': 'Tonalidad en lista',
  'sync.field.capoOverride': 'Capo en lista',
  'sync.field.tag': 'Etiqueta',
  'sync.field.song': 'Canción',
  'sync.value.yes': 'Sí',
  'sync.value.no': 'No',

  'sync.conflict.songBody':
    'Esta canción también se editó en otro dispositivo mientras estabas sin conexión. Se conservaron ambas versiones: elige cuál mantener o guarda ambas como canciones separadas.',
  'sync.conflict.entityBody':
    'Este elemento también se editó en otro dispositivo mientras estabas sin conexión. Se conservaron ambas versiones: elige cuál mantener.',
  'sync.conflict.remoteDeletedHeadline': '“{title}” se eliminó en otro dispositivo.',
  'sync.conflict.remoteDeletedBody':
    'Editaste este elemento sin conexión y fue eliminado en otro dispositivo. Restaura tu versión como copia nueva o déjalo eliminado.',
  'sync.conflict.songTagParentDeletedBody':
    'La canción o la etiqueta fue eliminada en otro dispositivo. Déjala eliminada para resolver este conflicto.',
  'sync.conflict.bothDeletedBody':
    'Este elemento se eliminó tanto en este dispositivo como en otro. Déjalo eliminado para resolver este conflicto.',
  'sync.conflict.localDeletedHeadline': '“{title}” se editó en otro dispositivo.',
  'sync.conflict.localDeletedBody':
    'Eliminaste este elemento en este dispositivo mientras otro dispositivo guardó cambios más recientes. Elige si conservar la versión del otro dispositivo o eliminarlo.',
  'sync.conflict.liveChildrenHeadline': '“{title}” aún tiene elementos en otro dispositivo.',
  'sync.conflict.liveChildrenBody':
    'Otro dispositivo agregó o conservó elementos dentro de esta entrada mientras la eliminabas sin conexión. Consérvala por ahora para que terminen de sincronizarse antes de decidir si eliminarla.',
  'sync.conflict.multipleHeadline': '{count} elementos tienen dos versiones.',
  'sync.conflict.multipleBody':
    'Se hicieron cambios en más de un dispositivo sin conexión. Todo se ha conservado hasta que elijas qué mantener.',
  'sync.conflict.parentDeletedNote':
    'El elemento principal se eliminó en otro dispositivo. Guardar tu versión creará una copia nueva.',
  'sync.conflict.thisDevice': 'Este dispositivo',
  'sync.conflict.otherDevice': 'Otro dispositivo',
  'sync.conflict.editedAt': 'Actualizado: {date}',
  'sync.conflict.deletedOnOther': 'Eliminado en otro dispositivo',
  'sync.conflict.deletedOnThis': 'Eliminado en este dispositivo',
  'sync.conflict.stepCount': 'Conflicto {current} de {total}',
  'sync.conflict.changedRetry':
    'Este elemento cambió mientras lo revisabas. Mira las versiones más recientes y elige de nuevo.',
  'sync.conflict.resolved': 'Conflicto resuelto.',
  'sync.conflict.failed': 'No se pudo guardar tu elección. Intenta de nuevo en un momento.',
  'sync.conflict.copySuffix': '(copia)',
  'sync.conflict.dialogTitle': 'Resolver conflictos de sincronización',
  'sync.conflict.dialogDescription':
    'Compara ambas versiones lado a lado. Nada se pierde hasta que elijas.',
  'sync.conflict.empty': 'Todos los conflictos de sincronización están resueltos.',

  'action.syncNow': 'Sincronizar ahora',
  'action.reviewConflicts': 'Revisar conflictos',
  'action.keepThisDevice': 'Conservar la de este dispositivo',
  'action.keepOtherDevice': 'Conservar la del otro dispositivo',
  'action.keepSong': 'Conservar canción',
  'action.keepSetlist': 'Conservar lista',
  'action.keepTag': 'Conservar etiqueta',
  'action.keepBothSongs': 'Conservar ambas como canciones',
  'action.keepBothSetlists': 'Conservar ambas como listas',
  'action.saveAsNewCopy': 'Guardar como copia nueva',
  'action.keepDeleted': 'Mantener eliminado',
  'action.discardAndReload': 'Descartar y recargar',
  'action.deleteLocalCopy': 'Eliminar copia local',
  'action.editItem': 'Abrir elemento',

  // Slice E0: diseño visual, listas compactas, acciones deslizables, gestión masiva y mapa de secciones.
  'action.back': 'Volver',
  'action.newShort': 'Nueva',
  'action.addToSetlist': 'Agregar a lista',
  'action.addTag': 'Agregar etiqueta',
  'action.favorite': 'Favorita',
  'action.unfavorite': 'Quitar de favoritas',
  'action.filters': 'Filtros',
  'action.filtersActive.one': 'Filtros (1 activo)',
  'action.filtersActive.other': 'Filtros ({count} activos)',
  'action.clearFilters': 'Limpiar filtros',
  'action.removeFilter': 'Quitar filtro “{label}”',
  'library.search.placeholder': 'Buscar canciones, artistas, letras o tonalidades…',
  'library.filters.heading': 'Ordenar y filtrar',
  'library.bulk.landmark': 'Acciones en lote',
  'library.bulk.deleteTitle.one': '¿Eliminar 1 canción?',
  'library.bulk.deleteTitle.other': '¿Eliminar {count} canciones?',
  'library.bulk.deleteBody.one':
    'Esto quita esta canción y todos sus arreglos de tu cancionero. Las listas que la incluyan mostrarán entradas faltantes. No se puede deshacer.',
  'library.bulk.deleteBody':
    'Esto quita las canciones seleccionadas y todos sus arreglos de tu cancionero. Las listas que las incluyan mostrarán entradas faltantes. No se puede deshacer.',
  'library.bulk.deleteBodyLarge':
    'Esto quita {count} canciones y todos sus arreglos de tu cancionero. Considera exportar primero un respaldo completo en Ajustes. Las listas que las incluyan mostrarán entradas faltantes. No se puede deshacer.',
  'library.bulk.archiveTitle.one': '¿Archivar 1 canción?',
  'library.bulk.archiveTitle.other': '¿Archivar {count} canciones?',
  'library.bulk.deleted.one': 'Se eliminó 1 canción.',
  'library.bulk.deleted.other': 'Se eliminaron {count} canciones.',
  'library.bulk.archived.one': 'Se archivó 1 canción.',
  'library.bulk.archived.other': 'Se archivaron {count} canciones.',
  'library.bulk.restored.one': 'Se restauró 1 canción.',
  'library.bulk.restored.other': 'Se restauraron {count} canciones.',
  'library.bulk.favorited.one': 'Se marcó 1 canción como favorita.',
  'library.bulk.favorited.other': 'Se marcaron {count} canciones como favoritas.',
  'library.bulk.unfavorited.one': 'Se quitó 1 canción de Favoritas.',
  'library.bulk.unfavorited.other': 'Se quitaron {count} canciones de Favoritas.',
  'library.bulk.tagged.one': 'Se etiquetó 1 canción con “{tag}”.',
  'library.bulk.tagged.other': 'Se etiquetaron {count} canciones con “{tag}”.',
  'library.bulk.alreadyTagged': 'Todas las canciones seleccionadas ya tienen la etiqueta “{tag}”.',
  'library.bulk.addedToSetlist.one': 'Se agregó 1 canción a “{name}”.',
  'library.bulk.addedToSetlist.other': 'Se agregaron {count} canciones a “{name}”.',
  'library.bulk.noChanges': 'Ninguna canción necesitó cambios.',
  'library.bulk.noneAvailable': 'Las canciones seleccionadas ya no están disponibles.',
  'library.bulk.tagDialogTitle.one': 'Agregar etiqueta a 1 canción',
  'library.bulk.tagDialogTitle.other': 'Agregar etiqueta a {count} canciones',
  'library.bulk.tagDialogDescription':
    'Elige una etiqueta existente o escribe el nombre de una nueva.',
  'library.bulk.tagLabel': 'Nombre de la etiqueta',
  'library.bulk.tagPlaceholder': 'p. ej., Adoración, Acústico, Pascua',
  'library.bulk.tagExisting': 'Etiquetas existentes',
  'library.bulk.tagEmpty': 'Escribe un nombre de etiqueta.',
  'library.bulk.tagTooLong': 'Mantén los nombres de etiqueta en {max} caracteres o menos.',
  'library.bulk.setlistDialogTitle.one': 'Agregar 1 canción a una lista',
  'library.bulk.setlistDialogTitle.other': 'Agregar {count} canciones a una lista',
  'library.bulk.setlistDialogDescription': 'Elige una lista activa o crea una nueva.',
  'library.bulk.setlistModeLabel': 'Lista de destino',
  'library.bulk.setlistModeExisting': 'Lista existente',
  'library.bulk.setlistModeNew': 'Lista nueva',
  'library.bulk.setlistChoose': 'Lista',
  'library.bulk.setlistNone': 'Aún no hay listas activas. Crea una nueva abajo.',
  'library.bulk.setlistLimit':
    'Una lista puede tener hasta {max} entradas. Elige otra lista o menos canciones.',
  'library.bulk.setlistMissing': 'Selecciona una lista primero.',
  'library.swipe.setlist': 'Lista',
  'library.swipe.unfavorite': 'Quitar “{title}” de favoritas',
  'library.swipe.addToSetlist': 'Agregar “{title}” a una lista',
  'library.swipe.archive': 'Archivar “{title}”',
  'library.swipe.restore': 'Restaurar “{title}”',
  'library.swipe.delete': 'Eliminar “{title}”',
  'setlists.swipe.perform': 'Tocar “{name}”',
  'setlists.swipe.archive': 'Archivar “{name}”',
  'setlists.swipe.restore': 'Restaurar “{name}”',
  'setlists.swipe.delete': 'Eliminar “{name}”',
  'setlists.confirmArchive.title': '¿Archivar “{name}”?',
  'setlists.confirmArchive.body':
    'Las listas archivadas salen de tus listas activas y puedes restaurarlas cuando quieras.',
  'setlists.status.archived': 'Se archivó “{name}”.',
  'setlists.status.restored': 'Se restauró “{name}”.',
  'setlists.status.deleted': 'Se eliminó “{name}”.',
  'song.sectionMap': 'Secciones de la canción',
  'settings.appearance': 'Apariencia',
  'settings.appearanceHelp': 'Elige claro, oscuro o sigue la apariencia de tu dispositivo.',

  // Slice E1: escenario, popover de acordes, salto de sección, pedales y duración.
  'chart.showChordDiagram': 'Mostrar diagrama del acorde {chord}',
  'diagram.popover.close': 'Cerrar diagrama de acorde',
  'diagram.popover.instrumentSwitch': 'Instrumento del diagrama',
  'diagram.popover.soundingWithCapo': 'Suena {chord} · Capo {fret}',
  'form.duration': 'Duración',
  'form.durationPlaceholder': '4:30',
  'form.error.duration': 'Usa una duración como 4:30 o 1:05:00.',
  'setlist.runtime.full': 'Duración total: {duration}',
  'setlist.runtime.partial': '{duration} ({timed} de {total} canciones con duración)',
  'perform.tempoBpm': '{bpm} BPM',
  'perform.nextUp.label': 'A continuación',
  'perform.nextUp.endOfSetlist': 'Fin de la lista',
  'perform.nextUp.missing': 'Faltante',
  'perform.sections': 'Secciones',
  'perform.sectionsDescription': 'Salta directamente a cualquier sección de esta canción.',
  'perform.sectionsClose': 'Cerrar secciones',
  'perform.fontScope': 'Alcance del tamaño de texto',
  'perform.fontScope.song': 'Esta canción',
  'perform.fontScope.all': 'Todas las canciones',
  'perform.fontScope.songOverrideHint': 'Esta canción usa {size} px hasta restablecer.',
  'perform.defaultScrollSpeed': 'Velocidad predeterminada',
  'perform.resetSongOverrides': 'Restablecer tamaño y desplazamiento de esta canción',
  'perform.autoScroll.timed': 'Por duración ({duration})',
  'perform.autoScroll.switchToManual': 'Por duración ({duration}). Cambiar a velocidad manual.',
  'perform.autoScroll.switchToTimed':
    'Velocidad {speed}. Cambiar a desplazamiento por duración ({duration}).',
  'perform.pedals': 'Pedal y teclas',
  'perform.pedalsConfigure': 'Configurar…',
  'perform.pedalsDescription':
    'Vincula tu pedal pasapáginas en los ajustes de Bluetooth de tu dispositivo y elige un perfil o asigna teclas abajo.',
  'perform.pedalsSummary': 'Cambio de página: {down} / {up}',
  'perform.pedalsSummaryUnset': 'Ajustes personalizados de pedal y teclas',
  'perform.pedals.presets': 'Perfil',
  'perform.pedals.preset.standard': 'Estándar',
  'perform.pedals.preset.arrowsVertical': 'Flechas arriba y abajo',
  'perform.pedals.preset.twoButtonArrows': 'Flechas de 2 botones',
  'perform.pedals.preset.custom': 'Personalizado',
  'perform.pedals.action.pageDown': 'Página siguiente',
  'perform.pedals.action.pageUp': 'Página anterior',
  'perform.pedals.action.nextSong': 'Siguiente canción',
  'perform.pedals.action.prevSong': 'Canción anterior',
  'perform.pedals.action.toggleAutoScroll': 'Iniciar o pausar desplazamiento',
  'perform.pedals.action.nextSection': 'Siguiente sección',
  'perform.pedals.action.prevSection': 'Sección anterior',
  'perform.pedals.unbound': 'Sin asignar',
  'perform.pedals.change': 'Cambiar',
  'perform.pedals.changeAction': 'Cambiar tecla para {action}',
  'perform.pedals.clear': 'Quitar',
  'perform.pedals.clearAction': 'Quitar tecla de {action}',
  'perform.pedals.listening': 'Presiona un pedal o una tecla…',
  'perform.pedals.reset': 'Restablecer valores',
  'perform.pedals.bound': 'Se asignó {action} a {key}.',
  'perform.pedals.boundCleared': 'Se asignó {action} a {key}. Se quitó de {previous}.',
  'perform.pedals.cleared': 'Se quitó la tecla de {action}.',
  'perform.pedals.cancelled': 'Asignación de tecla cancelada.',
  'perform.pedals.unsupportedKey':
    'Esa tecla no se puede asignar. Prueba con un botón del pedal, una flecha o una letra.',
  'perform.pedals.presetApplied': 'Se aplicó el perfil {preset}.',
  'perform.pedals.resetDone': 'Se restablecieron las teclas predeterminadas del pedal.',

  // Slice E2: pulso de escenario y afinador sin conexión.
  'nav.tools': 'Herramientas',
  'tools.subtitle': 'Metrónomo y afinador sin conexión, listos cuando los necesites.',
  'tools.modeLabel': 'Herramienta de escenario',
  'tools.tab.metronome': 'Metrónomo',
  'tools.tab.tuner': 'Afinador',
  'tools.metronome.description':
    'Pulso visual, cuenta previa de 1 compás y clic opcional. Funciona completamente sin conexión.',
  'tools.metronome.tempoUnit': 'BPM · {meter}',
  'tools.metronome.resetDefault': 'Restablecer',
  'tools.metronome.start': 'Iniciar',
  'tools.metronome.stop': 'Detener',
  'tools.metronome.countIn': 'Cuenta de 1 compás',
  'tools.metronome.clickOn': 'Clic activado',
  'tools.metronome.clickOff': 'Clic desactivado',
  'perform.timing.region': 'Pulso de escenario y afinador',
  'perform.timing.startPulse': 'Iniciar pulso visual',
  'perform.timing.stopPulse': 'Detener pulso visual',
  'perform.timing.countIn': 'Iniciar cuenta de 1 compás',
  'perform.timing.countInProgress': 'Cuenta {beat} de {total}',
  'perform.timing.clickOn': 'Desactivar sonido de clic',
  'perform.timing.clickOff': 'Activar sonido de clic',
  'perform.timing.openTempo': '{bpm} · {meter} — ajustar tempo y compás',
  'perform.timing.tempoMeter': '{bpm} · {meter}',
  'perform.timing.tempoTitle': 'Tempo y compás',
  'perform.timing.tempoLabel': 'Tempo',
  'perform.timing.stepBpm': '{delta} BPM',
  'perform.timing.meterLabel': 'Compás',
  'perform.timing.sourceChart': 'De este cifrado.',
  'perform.timing.sourceDefault': 'Este cifrado no tiene BPM definido — se usan {bpm} BPM.',
  'perform.timing.sourceSession': 'Ajustado solo para esta sesión. Tu cifrado queda intacto.',
  'perform.timing.resetToChart': 'Volver al cifrado',
  'perform.timing.silentSwitchHint':
    '¿Sin sonido? Revisa el volumen o el interruptor de silencio de tu dispositivo.',
  'perform.timing.audioFallback':
    'El sonido aún no pudo iniciarse. El pulso visual continúa en silencio.',
  'perform.timing.audioUnavailable':
    'El sonido de clic no está disponible en este dispositivo. El pulso visual continúa en silencio.',
  'perform.timing.retrySound': 'Reintentar sonido',
  'perform.timing.openTuner': 'Abrir afinador',
  'tuner.title': 'Afinador',
  'tuner.description':
    'Funciona sin conexión. El audio del micrófono permanece en este dispositivo y nunca se graba ni se envía.',
  'tuner.presetLabel': 'Instrumento',
  'tuner.preset.chromatic': 'Cromático',
  'tuner.preset.guitar': 'Guitarra',
  'tuner.preset.bass': 'Bajo',
  'tuner.preset.ukulele': 'Ukelele',
  'tuner.preset.violin': 'Violín',
  'tuner.start': 'Iniciar afinador',
  'tuner.stop': 'Detener afinador',
  'tuner.starting': 'Iniciando micrófono…',
  'tuner.idleHint': 'Pulsa Iniciar afinador y toca una nota.',
  'tuner.listeningHint': 'Escuchando — toca una nota sostenida.',
  'tuner.inTune': 'Afinado',
  'tuner.tuneUp': 'Bajo — sube la afinación',
  'tuner.tuneDown': 'Alto — baja la afinación',
  'tuner.centsPositive': '+{cents} cents',
  'tuner.centsNegative': '−{cents} cents',
  'tuner.centsZero': '0 cents',
  'tuner.frequencyHz': '{hz} Hz',
  'tuner.gaugeLabel': 'Indicador de precisión de afinación',
  'tuner.stringsLabel': 'Cuerdas',
  'tuner.stringAutoHint': 'Detectando la cuerda más cercana. Toca una cuerda para fijarla.',
  'tuner.stringLockedHint': 'Fijado en {note}. Toca otra vez para modo automático.',
  'tuner.referencePitch': 'Referencia La4 = {hz} Hz',
  'tuner.error.denied':
    'Se bloqueó el acceso al micrófono. Permite el acceso en tu navegador o en los ajustes del dispositivo e intenta de nuevo.',
  'tuner.error.noDevice': 'No se encontró ningún micrófono en este dispositivo.',
  'tuner.error.unavailable': 'La afinación con micrófono no está disponible en este navegador.',
  'tuner.error.generic':
    'El micrófono no pudo iniciarse o se interrumpió. Toca Iniciar afinador para intentarlo de nuevo.',

  // Slice E3: impresión y exportación a PDF.
  'print.title': 'Imprimir y PDF',
  'print.action.printNow': 'Imprimir / Guardar PDF',
  'print.action.printShort': 'Imprimir / PDF',
  'print.action.openInSafari': 'Abrir en Safari',
  'print.action.shareLink': 'Compartir enlace',
  'print.action.copyLink': 'Copiar enlace',
  'print.action.linkCopied': 'Enlace copiado',
  'print.action.options': 'Opciones',
  'print.action.floorSheet': 'Imprimir hoja de escenario',
  'print.action.booklet': 'Imprimir cuadernillo de cifrados',
  'print.group.printExport': 'Imprimir y exportar',
  'print.backToSong': 'Volver a la canción',
  'print.backToSetlist': 'Volver a la lista',
  'print.pdfHint': 'Usa el cuadro de impresión de tu navegador para imprimir o guardar un PDF.',
  'print.iosStandaloneHint':
    'Las apps instaladas en la pantalla de inicio de iPhone y iPad no pueden abrir el cuadro de impresión directamente. Abre esta página en Safari, o comparte o copia este enlace para imprimir o guardar un PDF.',
  'print.nonDestructiveNote':
    'Los cambios aquí son solo para imprimir. Tu arreglo guardado queda intacto.',
  'print.incomplete':
    'No se pudo verificar esta lista por completo en este dispositivo, así que no se puede imprimir. Vuelve a la lista e intenta de nuevo.',
  'print.unavailable':
    'La impresión no está disponible en este navegador. Prueba desde el menú Imprimir o Compartir de tu navegador.',
  'print.missingEntriesNotice.one':
    '1 canción de esta lista ya no está en tu biblioteca. No se imprimirá una página en blanco, pero seguirá figurando si incluyes el índice.',
  'print.missingEntriesNotice.other':
    '{count} canciones de esta lista ya no están en tu biblioteca. No se imprimirán páginas en blanco, pero seguirán figurando si incluyes el índice.',
  'print.floorMultiPageNote':
    'Las listas largas se reparten de forma equilibrada entre páginas para que cada canción siga siendo legible.',
  'print.bookletNothingToPrint':
    'Activa el índice o reemplaza las canciones faltantes para imprimir este cuadernillo.',
  'print.emptySong': 'Agrega un cifrado a esta canción antes de imprimir.',
  'print.emptySetlist': 'Agrega al menos una canción a esta lista antes de imprimir.',
  'print.loading': 'Preparando diseño de impresión…',
  'print.mode.label': 'Formato de impresión',
  'print.mode.floor': 'Hoja de escenario',
  'print.mode.booklet': 'Cuadernillo',
  'print.option.arrangement': 'Arreglo',
  'print.option.key': 'Tonalidad',
  'print.option.keyDown': 'Transponer un semitono hacia abajo',
  'print.option.keyUp': 'Transponer un semitono hacia arriba',
  'print.option.instrument': 'Instrumento',
  'print.option.capo': 'Capo',
  'print.option.capoNone': 'Sin capo',
  'print.option.display': 'Mostrar',
  'print.option.chordsAndLyrics': 'Acordes y letra',
  'print.option.lyricsOnly': 'Solo letra',
  'print.option.columns': 'Columnas',
  'print.option.oneColumn': '1 columna',
  'print.option.twoColumns': '2 columnas',
  'print.option.textSize': 'Tamaño de texto',
  'print.option.sizeCompact': 'Compacto',
  'print.option.sizeStandard': 'Estándar',
  'print.option.sizeLarge': 'Grande',
  'print.option.reset': 'Restablecer',
  'print.option.includeToc': 'Incluir índice',
  'print.option.showTiming': 'Mostrar tempo y duración',
  'print.option.showCues': 'Mostrar indicaciones',
  'print.option.showNotes': 'Mostrar notas de la lista',
  'print.booklet.tocTitle': 'Índice',
  'print.booklet.runningHeader': '{setlist} · #{position} de {total}',
  'print.booklet.colNumber': '#',
  'print.booklet.colSong': 'Canción',
  'print.booklet.colKey': 'Tono',
  'print.booklet.colTempo': 'Tempo',
  'print.booklet.colLength': 'Duración',
  'print.floor.pageOf': 'Página {page} de {total}',
  'print.keyCapo': 'Capo {fret}',
  'print.keyWithCapo': '{key} · Capo {fret} ({shape})',
  'print.keyWithCapoNoShape': '{key} · Capo {fret}',
  'print.titleSuffix.floor': 'Hoja de escenario',
  'print.titleSuffix.booklet': 'Cuadernillo de cifrados',
  'print.meta.bpm': '{bpm} BPM',
  'print.meta.emptyCell': '—',
  'print.meta.separator': '·',
  'print.missingBadge': 'Faltante',

  // Slice E4: sistemas de notación y directivas ChordPro.
  'settings.notation': 'Notación de acordes',
  'settings.notationHelp':
    'Elige cómo se muestran los acordes en este dispositivo. Tus cifrados guardados quedan intactos.',
  'notation.english': 'Anglosajona (C D E)',
  'notation.solfege': 'Solfeo (Do Re Mi)',
  'notation.german': 'Alemana (H)',
  'notation.nashville': 'Nashville (1 4 5)',
  'notation.roman': 'Romana (I IV V)',
  'notation.short.nashville': 'números de Nashville',
  'notation.short.roman': 'números romanos',
  'chart.setupBanner': 'Notas',
  'section.harmony': 'Indicación vocal',
  'chart.notationNeedsKey':
    'Agrega una tonalidad para ver los acordes en {notation}. Por ahora se muestran en notación anglosajona.',
  'chart.notationUnsupportedQuality':
    'Algunos acordes no se pueden mostrar en números romanos, así que se muestran en notación anglosajona.',
  'diagram.guitar.customShape': 'Posición personalizada',
  'diagram.popover.soundingOnly': 'Suena {chord}',
  'editor.role.define': 'Acorde personalizado',
  'editor.role.chorusRecall': 'Repetición de coro',
  'lint.invalidDefine':
    'Esta definición de acorde personalizado no se puede leer. Revisa el nombre del acorde y los números de traste.',
  'import.flag.keyNormalized':
    'Línea {line}: se convirtió una tonalidad en solfeo a notación anglosajona para que funcionen la transposición y el cambio de notación.',

  // Slice E5: diagramas de ukelele y bajo.
  'instrument.ukulele': 'Ukelele',
  'instrument.bass': 'Bajo',
  'diagram.ukulele.label': '{chord} en ukelele',
  'diagram.ukulele.strings': 'Cuerdas G, C, E, A: {frets}',
  'diagram.bass.label': '{chord} en bajo',
  'diagram.bass.strings': 'Nota grave {note}. Cuerdas E, A, D, G: {frets}',
  'diagram.bass.note': 'Bajo {note}',

  // Slice E6: interfaz en español.
  'settings.language': 'Idioma',
  'settings.languageHelp':
    'Cambia los menús y controles en este dispositivo. Tus canciones y sus etiquetas de idioma quedan intactas.',
  'settings.language.en': 'English',
  'settings.language.es': 'Español',
  'library.swipe.unfavoriteLabel': 'Quitar',
  'sync.thisDevice': 'Este dispositivo',
  'pedal.key.pageDown': 'Av Pág',
  'pedal.key.pageUp': 'Re Pág',
  'pedal.key.arrowDown': 'Flecha abajo',
  'pedal.key.arrowUp': 'Flecha arriba',
  'pedal.key.arrowRight': 'Flecha derecha',
  'pedal.key.arrowLeft': 'Flecha izquierda',
  'pedal.key.space': 'Espacio',
  'pedal.key.enter': 'Intro',
  'pedal.key.home': 'Inicio',
  'pedal.key.end': 'Fin',
  'pedal.key.backspace': 'Retroceso',
  'pedal.key.delete': 'Suprimir',

  // Slice E7: auditoría de catálogo, barra Fuente móvil, gestos configurables y mejoras de importación.
  'import.flag.entitiesCleaned':
    'Línea {line}: se limpiaron símbolos de texto web a caracteres normales. Revisa la letra antes de importar.',
  'setlist.import.error.unsupportedFormat':
    'Elige un paquete de lista .zip o un archivo .csv o .html de Setlist Helper.',
  'setlist.import.error.empty':
    'No se encontraron canciones en este archivo de lista. Tu cancionero actual no ha cambiado.',
  'setlist.import.setlistName': 'Nombre de la lista',
  'setlist.import.truncated.one':
    'Solo se pueden importar las primeras {limit} canciones en una lista. Quedó fuera 1 canción más.',
  'setlist.import.truncated.other':
    'Solo se pueden importar las primeras {limit} canciones en una lista. Quedaron fuera {count} canciones más.',
  'setlist.import.status.skip': 'Omitida',
  'setlist.import.helperChoice.reuse': 'Usar “{title}” del cancionero',
  'setlist.import.helperChoice.new': 'Crear como canción nueva',
  'setlist.import.helperChoice.skip': 'Omitir esta canción',
  'setlist.import.helperChoice.pick': 'Vincular con “{title}”',
  'setlist.import.helperChoice.label': 'Acción para “{title}”',
  'setlist.import.helperSummary': '{included} de {total} canciones listas para importar',
  'setlist.import.keyCapoBadge': 'Tono {key} · Capo {capo}',
  'setlist.import.keyBadge': 'Tono {key}',
  'setlist.import.capoBadge': 'Capo {capo}',

  'settings.catalogQuality': 'Calidad del catálogo',
  'settings.catalogQualityHelp':
    'Encuentra diferencias en nombres de artistas o etiquetas, y canciones sin tonalidad o artista.',
  'settings.catalogQualityOpen': 'Revisar catálogo',
  'audit.title': 'Calidad del catálogo',
  'audit.backToSettings': 'Volver a Ajustes',
  'audit.subtitle':
    'Unifica variaciones de escritura en tu cancionero. Los cambios se guardan en este dispositivo y se sincronizan cuando vuelvas a conectarte.',
  'audit.loading': 'Revisando tu cancionero…',
  'audit.allClearTitle': 'Tu catálogo está en orden.',
  'audit.allClearBody':
    'No se encontraron diferencias en nombres de artistas o etiquetas ni datos faltantes en tus canciones.',
  'audit.artistsHeading': 'Nombres de artistas',
  'audit.artistsEmpty': 'Todos los nombres de artistas están unificados.',
  'audit.tagsHeading': 'Nombres de etiquetas',
  'audit.duplicateTags': 'Duplicado — bloquea el respaldo completo',
  'audit.duplicateTagLinks': 'Vínculos de etiquetas duplicados',
  'audit.tagLinkHelp':
    'Al limpiar cada par, la etiqueta queda una sola vez en la canción y se quitan solo los vínculos extra. Los cambios se guardan en este dispositivo y se sincronizan cuando vuelvas a conectarte.',
  'audit.keepOneLink': 'Conservar un vínculo',
  'audit.tagLinkFixed': 'Se conservó un solo vínculo para esta canción y etiqueta.',
  'audit.tagNameTaken': '“{name}” ya pertenece a otra etiqueta. Elige una escritura diferente.',
  'audit.ambiguousTagName':
    'Esa escritura coincide con más de una etiqueta, así que no se puede usar para unificar este grupo. Elige una escritura diferente o unifica primero el grupo marcado como “Duplicado — bloquea el respaldo completo”.',
  'audit.tagsEmpty': 'Todos los nombres de etiquetas están unificados.',
  'audit.missingKeyHeading': 'Canciones sin tonalidad',
  'audit.missingArtistHeading': 'Canciones sin artista',
  'audit.missingEmpty': 'Todas las canciones activas tienen este dato completo.',
  'audit.groupCount.one': '1 canción',
  'audit.groupCount.other': '{count} canciones',
  'audit.chooseSpelling': 'Conservar escritura',
  'audit.customSpellingLabel': 'Escritura a conservar',
  'audit.unify': 'Unificar',
  'audit.unifying': 'Unificando…',
  'audit.artistUnified.one': 'Se actualizó 1 canción a “{name}”.',
  'audit.artistUnified.other': 'Se actualizaron {count} canciones a “{name}”.',
  'audit.artistUnifiedSkipped.one': '1 cifrado no se pudo actualizar automáticamente.',
  'audit.artistUnifiedSkipped.other': '{count} cifrados no se pudieron actualizar automáticamente.',
  'audit.tagUnified.one': 'Se unificaron las etiquetas en “{name}” en 1 canción.',
  'audit.tagUnified.other': 'Se unificaron las etiquetas en “{name}” en {count} canciones.',
  'audit.tagUnifiedNoSongs': 'Se unificaron las etiquetas en “{name}”.',
  'audit.invalidArtist':
    'Escribe un nombre de artista de hasta {max} caracteres, sin llaves ni saltos de línea.',
  'audit.invalidTag': 'Escribe un nombre de etiqueta de hasta 60 caracteres.',

  'settings.swipeActions': 'Gestos al deslizar',
  'settings.swipeActionsConfigure': 'Configurar',
  'settings.swipeActionsSummaryDefault': 'Acciones predeterminadas en este dispositivo',
  'settings.swipeActionsSummaryCustom': 'Acciones personalizadas guardadas en este dispositivo',
  'settings.swipe.dialogTitle': 'Gestos al deslizar',
  'settings.swipe.dialogDescription':
    'Elige qué acciones aparecen al deslizar canciones o listas en este dispositivo. Las acciones de eliminación siempre piden confirmación.',
  'settings.swipe.tabLibrary': 'Biblioteca y borradores',
  'settings.swipe.tabSetlists': 'Listas',
  'settings.swipe.rightHeading': 'Deslizar a la derecha',
  'settings.swipe.leftHeading': 'Deslizar a la izquierda',
  'settings.swipe.primary': 'Acción principal',
  'settings.swipe.secondary': 'Acción secundaria',
  'settings.swipe.longSwipe': 'Deslizamiento largo',
  'settings.swipe.none': 'Desactivado',
  'settings.swipe.action.favorite': 'Favorita / Quitar',
  'settings.swipe.action.addToSetlist': 'Agregar a lista',
  'settings.swipe.action.addTag': 'Agregar etiqueta',
  'settings.swipe.action.archive': 'Archivar / Restaurar',
  'settings.swipe.action.delete': 'Eliminar',
  'settings.swipe.action.perform': 'Tocar',
  'settings.swipe.action.duplicate': 'Duplicar',
  'settings.swipe.reset': 'Restablecer',
  'library.swipe.tagLabel': 'Etiqueta',
  'library.swipe.addTag': 'Agregar etiqueta a “{title}”',
  'setlists.swipe.duplicate': 'Duplicar “{name}”',
  'setlists.duplicated': 'Se duplicó “{name}”.',

  'editor.sourceToolbar.label': 'Inserción rápida en Fuente',
  'editor.sourceToolbar.chord': 'Insertar corchetes de acorde',
  'editor.sourceToolbar.slash': 'Insertar barra de bajo',
  'editor.sourceToolbar.sharp': 'Insertar sostenido o marca',
  'editor.sourceToolbar.tag': 'Insertar llaves',
  'editor.sourceToolbar.verse': 'Estrofa',
  'editor.sourceToolbar.verseLabel': 'Insertar bloque de estrofa',
  'editor.sourceToolbar.chorus': 'Coro',
  'editor.sourceToolbar.chorusLabel': 'Insertar bloque de coro',
  'editor.sourceToolbar.bridge': 'Puente',
  'editor.sourceToolbar.bridgeLabel': 'Insertar bloque de puente',
  'editor.sourceToolbar.comment': 'Nota',
  'editor.sourceToolbar.commentLabel': 'Insertar nota de interpretación',
  'editor.sourceToolbar.harmony': 'Vocal',
  'editor.sourceToolbar.harmonyLabel': 'Insertar indicación vocal',
  'editor.sourceToolbar.cheatSheet': 'Guía',
  'editor.sourceToolbar.cheatSheetLabel': 'Mostrar u ocultar guía rápida de ChordPro',
  'editor.cheatSheet.title': 'Guía rápida de ChordPro',
  'editor.cheatSheet.subtitle': 'Toca cualquier ejemplo para insertarlo en el cursor.',
  'editor.cheatSheet.group.chords': 'Acordes e indicaciones',
  'editor.cheatSheet.group.details': 'Datos de la canción',
  'editor.cheatSheet.group.sections': 'Secciones y repeticiones',
  'editor.cheatSheet.group.notes': 'Notas y posiciones personalizadas',
  'editor.cheatSheet.item.chord': 'Coloca un acorde sobre la siguiente sílaba',
  'editor.cheatSheet.item.slash': 'Acorde con nota grave alterna',
  'editor.cheatSheet.item.inlineCue': 'Indicación breve sobre la letra',
  'editor.cheatSheet.item.title': 'Título de la canción',
  'editor.cheatSheet.item.artist': 'Artista o compositor',
  'editor.cheatSheet.item.key': 'Tonalidad original',
  'editor.cheatSheet.item.tempo': 'Tempo en pulsos por minuto',
  'editor.cheatSheet.item.duration': 'Duración para desplazamiento y tiempo de lista',
  'editor.cheatSheet.item.verse': 'Envuelve una sección de estrofa',
  'editor.cheatSheet.item.chorus': 'Envuelve una sección de coro',
  'editor.cheatSheet.item.chorusRecall': 'Repite el coro aquí',
  'editor.cheatSheet.item.comment': 'Nota de interpretación o indicación',
  'editor.cheatSheet.item.harmony': 'Armonía vocal o coro de apoyo',
  'editor.cheatSheet.item.define': 'Posición personalizada de guitarra',

  // Slice G1 — Temporary camera/image/PDF scanning & batch conversion (IMP-05–08)
  'import.flag.ocrUncertain':
    'Línea {line}: algunos acordes o palabras del escaneo necesitan una revisión rápida.',
  'import.scan.heading': 'Escanear cifrado en papel o importar PDF',
  'import.scan.intro':
    'Todo se convierte en este dispositivo. Las imágenes y los PDF originales son temporales y nunca se guardan ni se sincronizan.',
  'import.scan.takePhoto': 'Tomar foto',
  'import.scan.chooseFiles': 'Elegir imágenes o PDF',
  'import.scan.languageLabel': 'Idioma de escaneo',
  'import.scan.lang.eng': 'Inglés',
  'import.scan.lang.spa': 'Español',
  'import.scan.lang.both': 'Inglés + Español',
  'import.scan.packsHeading': 'Idiomas para escanear sin conexión',
  'import.scan.pack.checking': 'Comprobando los idiomas de escaneo en este dispositivo…',
  'import.scan.pack.timeout':
    'No se pudieron confirmar los idiomas de escaneo a tiempo. Intenta de nuevo.',
  'import.scan.pack.unavailable':
    'No se pudieron confirmar los idiomas de escaneo en este dispositivo. Intenta de nuevo.',
  'import.scan.pack.unsupported':
    'Este navegador no puede leer imágenes ni PDF escaneados. Aún puedes importar PDF con texto seleccionable.',
  'import.scan.pack.noWorker':
    'Este navegador no puede leer imágenes ni archivos PDF. Importa texto sin formato.',
  'import.scan.pack.detached':
    'Esta ventana aún no está conectada al escaneo sin conexión. Termina cualquier revisión primero y luego recarga: recargar borra los escaneos temporales.',
  'import.scan.pack.outdated':
    'Esta ventana usa otra versión de Alabaster Notes. Termina cualquier revisión primero y luego recarga: recargar borra los escaneos temporales.',
  'import.scan.pack.online':
    'Esto necesita conexión a internet y descarga el lector de escaneo solo para estos archivos. No se guardará para usarlo sin conexión.',
  'import.scan.pack.changed':
    'Cambiaron los archivos de escaneo por descargar. Revisa el tamaño actualizado antes de descargar.',
  'import.scan.pack.continues':
    'Cancelar la conversión descarta los escaneos pendientes, pero una descarga ya iniciada puede continuar aunque salgas.',
  'import.scan.pack.uncertain':
    'La descarga podría seguir en curso. Comprueba el estado antes de volver a descargar.',
  'import.scan.status.retry': 'Puedes volver a intentar la conversión.',
  'import.scan.error.startup': 'No se pudo iniciar el lector de escaneo. Intenta de nuevo.',
  'import.scan.packsDevNote':
    'Los idiomas de escaneo sin conexión no se guardan en este modo, pero aún puedes descargar el lector en línea para cada lote.',
  'import.scan.pack.available': 'Disponible sin conexión',
  'import.scan.pack.updateNeeded': 'Actualización necesaria ({size})',
  'import.scan.pack.notDownloaded': 'Sin descargar ({size})',
  'import.scan.pack.download': 'Descargar',
  'import.scan.pack.update': 'Actualizar',
  'import.scan.pack.remove': 'Quitar',
  'import.scan.pack.downloading': 'Descargando archivos de escaneo ({completed} de {total})…',
  'import.scan.pack.sizeMb': '{mb} MB',
  'import.scan.prompt.title': '¿Descargar archivos de escaneo para {language} ({size})?',
  'import.scan.prompt.body':
    'Esto descarga el lector local una sola vez desde esta app para que las imágenes y los PDF escaneados se conviertan en este dispositivo, incluso sin conexión.',
  'import.scan.prompt.confirm': 'Descargar y convertir',
  'import.scan.prompt.cancel': 'Cancelar',
  'import.scan.status.queued': 'En espera',
  'import.scan.status.waitingAssets': 'Esperando la descarga del idioma de escaneo',
  'import.scan.status.reading': 'Leyendo página {current} de {total}…',
  'import.scan.status.converting': 'Convirtiendo…',
  'import.scan.status.ready': 'Listo para revisar',
  'import.scan.status.readyPages': 'Listo · {count} páginas',
  'import.scan.status.readyCheck.one': 'Listo · 1 detalle por revisar',
  'import.scan.status.readyCheck.other': 'Listo · {count} detalles por revisar',
  'import.scan.status.readyPagesCheck.one': 'Listo · {pages} páginas · 1 detalle por revisar',
  'import.scan.status.readyPagesCheck.other':
    'Listo · {pages} páginas · {count} detalles por revisar',
  'import.scan.combineImages.label': 'Combinar imágenes seleccionadas en una canción',
  'import.scan.combineImages.hint':
    'Trata varias fotos o capturas elegidas juntas como páginas de una sola canción en orden. Los PDF se mantienen separados.',
  'import.scan.source.pdfText': 'Texto del PDF',
  'import.scan.source.image': 'Leído de la imagen',
  'import.scan.source.mixed': 'Texto de PDF e imagen',
  'import.scan.source.ai': 'Escaneo inteligente',
  'import.scan.modeLabel': 'Modo de escaneo',
  'import.scan.mode.local': 'En el dispositivo',
  'import.scan.mode.smart': 'Escaneo inteligente (En línea)',
  'import.scan.mode.localHint':
    'Se procesa en privado en este dispositivo y funciona sin conexión al descargar un idioma.',
  'import.scan.mode.smartHint':
    'Envía imágenes temporales reducidas al servidor solo para convertirlas (nunca se guardan ni registran) para mejorar la lectura de dos columnas, modo oscuro y cifrados con anotaciones. Si no hay conexión, usa el escaneo en el dispositivo.',
  'import.scan.status.fallbackNotice':
    'El escaneo inteligente no estuvo disponible, así que este archivo se leyó en el dispositivo. Revísalo con cuidado.',
  'import.scan.error.smartOffline':
    'El escaneo inteligente necesita conexión a internet. Conéctate e intenta de nuevo, o cambia al escaneo en el dispositivo.',
  'import.scan.error.smartRetry':
    'El escaneo inteligente está ocupado en este momento. Intenta de nuevo en unos segundos, o cambia al escaneo en el dispositivo.',
  'import.scan.error.smartAuth':
    'Vuelve a iniciar sesión para usar el escaneo inteligente. Tu cancionero local sigue seguro y puedes cambiar al escaneo en el dispositivo en cualquier momento.',
  'import.scan.error.smartFailed':
    'El escaneo inteligente no pudo leer este archivo en este momento. Intenta de nuevo o cambia al escaneo en el dispositivo.',
  'import.scan.review.aiReminder':
    'Revisa bien los acordes y la letra frente a la imagen original antes de aceptar.',
  'import.scan.review.parserWarningsHeading': 'Detalles del cifrado por revisar',
  'import.scan.review.parserLine': 'Línea {line} · {message}',
  'import.scan.action.review': 'Revisar lado a lado',
  'import.scan.action.accept': 'Aceptar',
  'import.scan.action.discard': 'Descartar',
  'import.scan.action.acceptAll': 'Agregar todo a la lista de importación',
  'import.scan.action.cancel': 'Cancelar conversión',
  'import.scan.action.cancelSelection': 'Cancelar esta selección',
  'import.scan.action.clearAll': 'Limpiar todos los escaneos',
  'import.scan.reviewWarning':
    'Al escanear pueden leerse mal algunos acordes o palabras. Revisa cada cifrado antes de guardarlo.',
  'import.scan.error.type': '{name}: elige un archivo PNG, JPEG, WebP, BMP, GIF o PDF.',
  'import.scan.error.tooLarge': '{name}: este archivo supera los 20 MB.',
  'import.scan.error.named': '{name}: {reason}',
  'import.scan.error.fileAccess':
    'No se pudo abrir este archivo. Comprueba que esté disponible en este dispositivo y vuelve a elegirlo.',
  'import.scan.error.dimensions':
    'Esta imagen supera los 8192 píxeles en un lado o los 36 MP en total. Elige una foto más pequeña o una captura de pantalla.',
  'import.scan.error.header':
    'No se pudo verificar este archivo como imagen fija. Elige una imagen fija en PNG o JPEG.',
  'import.scan.error.previewFull':
    'No hay espacio para esta vista previa. Tus otros escaneos y cambios siguen intactos. Acepta o descarta escaneos anteriores, o divide un PDF grande, y vuelve a elegir el archivo.',
  'import.scan.error.pdfLoad':
    'El lector de PDF no se pudo cargar o se detuvo. Revisa tu conexión y vuelve a elegir el archivo.',
  'import.scan.error.pdfSupport':
    'No se puede usar el lector de PDF aquí. Importa imágenes o texto sin formato.',
  'import.scan.error.pdfDimensions':
    'Una imagen de este PDF supera los 36 MP. Reduce su resolución y vuelve a elegir el PDF.',
  'import.scan.error.pdfEmpty':
    'No se encontró texto legible. Puede que se hayan omitido imágenes grandes. Prueba con un PDF de menor resolución o importa las páginas como imágenes.',
  'import.scan.error.timeout':
    'Este archivo tardó demasiado en leerse. Vuelve a elegirlo o prueba con una copia más pequeña.',
  'import.scan.error.previousImage':
    'No se pudo abrir este archivo porque aún se estaba cargando una imagen anterior. Espera un momento y vuelve a elegir este archivo.',
  'import.scan.pdfWarning':
    'Pueden faltar imágenes grandes en la vista previa y en el texto. Revisa el PDF original antes de guardar.',
  'import.scan.error.tooMany': 'Solo se pueden poner en espera {max} imágenes o PDF a la vez.',
  'import.scan.error.tooManyPages':
    'Este PDF tiene {pages} páginas. Divídelo en archivos de {max} páginas o menos.',
  'import.scan.error.unreadable':
    'No se pudo leer este archivo. Intenta con una foto más clara o expórtalo como texto sin formato.',
  'import.scan.error.empty': 'No se encontró texto legible del cifrado en este archivo.',
  'import.scan.error.offline':
    'Conéctate a internet una vez para descargar este idioma de escaneo y usarlo sin conexión.',
  'import.scan.error.auth':
    'Tu cancionero local sigue seguro. Vuelve a iniciar sesión o recarga la app para descargar los archivos de escaneo.',
  'import.scan.error.storageFull':
    'Este dispositivo tiene poco espacio disponible. Libera espacio o exporta un respaldo antes de descargar idiomas de escaneo.',
  'import.scan.error.performing':
    'Sal del Modo escenario en todas las ventanas e intenta de nuevo.',
  'import.scan.error.failed':
    'No se pudieron descargar los archivos de escaneo en este momento. Revisa tu conexión e intenta de nuevo.',
  'import.scan.review.description':
    'Compara el original temporal con el texto editable. Puedes corregir las partes que no se agregaron a la lista de importación.',
  'import.scan.review.batchPosition': '{current} de {total}',
  'import.scan.review.prevItem': 'Anterior',
  'import.scan.review.nextItem': 'Siguiente',
  'import.scan.review.viewModeLabel': 'Vista de revisión',
  'import.scan.review.pane.both': 'Lado a lado',
  'import.scan.review.pane.original': 'Original',
  'import.scan.review.pane.chart': 'Cifrado editable',
  'import.scan.review.pagePosition': 'Página {current} de {total}',
  'import.scan.review.prevPage': 'Página anterior',
  'import.scan.review.nextPage': 'Página siguiente',
  'import.scan.review.zoomIn': 'Acercar',
  'import.scan.review.fitView': 'Ajustar a la vista',
  'import.scan.review.showHighlights': 'Mostrar marcas',
  'import.scan.review.tempNote':
    'Esta vista previa temporal se elimina cuando agregas todas las partes a la lista de importación, descartas el escaneo o sales.',
  'import.scan.review.noPreview': 'La vista previa original no está disponible para este archivo.',
  'import.scan.review.editText': 'Editar texto',
  'import.scan.review.previewChart': 'Vista previa',
  'import.scan.review.acceptToList': 'Agregar a la lista de importación',
  'import.scan.review.discardScan': 'Descartar escaneo',
  'import.scan.review.close': 'Cerrar',
  'import.scan.review.previewAlt': 'Vista previa temporal de {name}, página {page}',
  'import.scan.reason.slashChord': 'Revisar acorde con bajo',
  'import.scan.reason.accidental': 'Revisar sostenido o bemol',
  'import.scan.reason.handwrittenMark': 'Posible marca manuscrita',
  'import.scan.reason.lowConfidence': 'Difícil de leer con claridad',
  'import.scan.reason.ambiguousChord': 'Revisar símbolo de acorde',
  'import.scan.review.flagLine': 'Línea {line} · {token} · {reason}',
}

export const catalog: Record<CopyKey, string> = { ...approved, ...proposed }

const ES_NUMBER = new Intl.NumberFormat('es')

export function t(key: CopyKey): string {
  return catalog[key]
}

/** The placeholder names in a Spanish catalog string, in order. */
export function placeholders(key: CopyKey): string[] {
  return extractPlaceholders(catalog[key])
}

/** Node-safe Spanish template formatter matching `en.ts`. */
export function format(key: CopyKey, params: CopyParams = {}): string {
  return formatTemplate(key, catalog[key], params, (value) => ES_NUMBER.format(value))
}

export function documentTitle(screen: CopyKey): string {
  return screen === 'app.name' ? t('app.name') : documentTitleFor(t(screen))
}

export function documentTitleFor(text: string): string {
  return `${text} · ${t('app.name')}`
}
