package com.typeward.app

import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.os.CancellationSignal
import android.os.FileObserver
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.DocumentsContract.Root
import android.provider.DocumentsProvider
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/**
 * Shows the projects in Android's Files app and in the file pickers of other
 * apps. The projects are in the app's private storage, which nothing else can
 * reach.
 *
 * A document id is the path below the projects folder, with a leading slash.
 * Ids come back from other apps, so each one is resolved and checked again on
 * every call ([fileFor]). Names that start with a dot stay hidden: those are
 * `.typeward`, `.git` and the folders of synced projects, where a change made by
 * hand breaks the project.
 */
class ProjectsProvider : DocumentsProvider() {
  companion object {
    private const val ROOT_ID = "projects"
    private const val TOP = "/"

    private val ROOT_COLUMNS = arrayOf(
      Root.COLUMN_ROOT_ID, Root.COLUMN_DOCUMENT_ID, Root.COLUMN_TITLE, Root.COLUMN_ICON,
      Root.COLUMN_FLAGS, Root.COLUMN_AVAILABLE_BYTES
    )
    private val DOCUMENT_COLUMNS = arrayOf(
      Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
      Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS
    )

    fun authority(context: Context) = "${context.packageName}.documents"

    /** The projects folder, spelled as in `settings::default_projects_root`. */
    private fun top(context: Context) = File(context.dataDir, "Typeward").canonicalFile

    /** The file an id stands for, or an exception when it is none of ours to show. */
    fun fileFor(context: Context, id: String): File {
      val top = top(context)
      val file = File(top, id).canonicalFile
      if (idOf(top, file) != id) throw FileNotFoundException("No such document")
      return file
    }

    /**
     * Resolved links, `..` and hidden names all end here: only the one spelling
     * that this function gives a visible file inside the folder is an id.
     */
    private fun idOf(top: File, file: File): String {
      if (file == top) return TOP
      val rel = file.relativeToOrNull(top)?.path ?: return ""
      return if (rel.split('/').any { it.startsWith(".") }) "" else TOP + rel
    }
  }

  private fun file(id: String) = fileFor(context!!, id)

  private fun id(file: File) = idOf(top(context!!), file)

  private fun childrenUri(parentId: String) =
    DocumentsContract.buildChildDocumentsUri(authority(context!!), parentId)

  override fun onCreate() = true

  override fun queryRoots(projection: Array<String>?): Cursor {
    val cursor = MatrixCursor(projection ?: ROOT_COLUMNS)
    val top = top(context!!)
    // The app makes it on the first start, but it can be asked before that.
    top.mkdirs()
    cursor.newRow()
      .add(Root.COLUMN_ROOT_ID, ROOT_ID)
      .add(Root.COLUMN_DOCUMENT_ID, TOP)
      .add(Root.COLUMN_TITLE, context!!.getString(R.string.app_name))
      .add(Root.COLUMN_ICON, R.mipmap.ic_launcher)
      .add(
        Root.COLUMN_FLAGS,
        Root.FLAG_LOCAL_ONLY or Root.FLAG_SUPPORTS_CREATE or Root.FLAG_SUPPORTS_IS_CHILD
      )
      .add(Root.COLUMN_AVAILABLE_BYTES, top.usableSpace)
    return cursor
  }

  override fun queryDocument(documentId: String, projection: Array<String>?): Cursor {
    val cursor = MatrixCursor(projection ?: DOCUMENT_COLUMNS)
    val file = file(documentId)
    if (!file.exists()) throw FileNotFoundException("No such document")
    addRow(cursor, file)
    return cursor
  }

  override fun queryChildDocuments(
    parentDocumentId: String,
    projection: Array<String>?,
    sortOrder: String?
  ): Cursor {
    val cursor = Watched(projection ?: DOCUMENT_COLUMNS, file(parentDocumentId), parentDocumentId)
    file(parentDocumentId).listFiles().orEmpty()
      // A link that leads elsewhere has no id, and neither has a hidden name.
      .filter { it.canonicalFile == it.absoluteFile && id(it).isNotEmpty() }
      .forEach { addRow(cursor, it) }
    return cursor
  }

  /** A listing that hears about changes the app itself makes, a compile for one. */
  private inner class Watched(columns: Array<String>, dir: File, parentId: String) :
    MatrixCursor(columns) {
    private val events =
      FileObserver.CREATE or FileObserver.DELETE or FileObserver.CLOSE_WRITE or
        FileObserver.MOVED_FROM or FileObserver.MOVED_TO
    private val observer = object : FileObserver(dir, events) {
      override fun onEvent(event: Int, path: String?) {
        if (path != null && !path.startsWith(".")) changed(parentId)
      }
    }

    init {
      setNotificationUri(context!!.contentResolver, childrenUri(parentId))
      observer.startWatching()
    }

    override fun close() {
      super.close()
      observer.stopWatching()
    }
  }

  private fun changed(parentId: String) =
    context!!.contentResolver.notifyChange(childrenUri(parentId), null)

  private fun addRow(cursor: MatrixCursor, file: File) {
    val id = id(file)
    val flags = when {
      id == TOP -> Document.FLAG_DIR_SUPPORTS_CREATE
      file.isDirectory ->
        Document.FLAG_DIR_SUPPORTS_CREATE or Document.FLAG_SUPPORTS_DELETE or
          Document.FLAG_SUPPORTS_RENAME
      else ->
        Document.FLAG_SUPPORTS_WRITE or Document.FLAG_SUPPORTS_DELETE or
          Document.FLAG_SUPPORTS_RENAME
    }
    cursor.newRow()
      .add(Document.COLUMN_DOCUMENT_ID, id)
      .add(
        Document.COLUMN_DISPLAY_NAME,
        if (id == TOP) context!!.getString(R.string.app_name) else file.name
      )
      .add(Document.COLUMN_MIME_TYPE, typeOf(file))
      .add(Document.COLUMN_SIZE, if (file.isDirectory) null else file.length())
      .add(Document.COLUMN_LAST_MODIFIED, file.lastModified())
      .add(Document.COLUMN_FLAGS, flags)
  }

  private fun typeOf(file: File): String {
    if (file.isDirectory) return Document.MIME_TYPE_DIR
    val extension = file.extension.lowercase()
    // Android knows .tex and .bib but not .typ, and an unknown type hides the
    // file from an app that asks for text.
    if (extension == "typ") return "text/x-typst"
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
      ?: "application/octet-stream"
  }

  override fun openDocument(
    documentId: String,
    mode: String,
    signal: CancellationSignal?
  ): ParcelFileDescriptor {
    // The write modes would make a missing file, past the name check that
    // createDocument does.
    val file = file(documentId)
    if (!file.isFile) throw FileNotFoundException("No such document")
    // Most apps save with a plain "w", which leaves the end of a longer old file
    // in place since Android 10.
    val opened = ParcelFileDescriptor.parseMode(if (mode == "w") "wt" else mode)
    return ParcelFileDescriptor.open(file, opened)
  }

  override fun createDocument(
    parentDocumentId: String,
    mimeType: String,
    displayName: String
  ): String {
    val parent = file(parentDocumentId)
    val isDir = mimeType == Document.MIME_TYPE_DIR
    val file = freeName(parent, checkedName(displayName))
    val made = if (isDir) file.mkdir() else file.createNewFile()
    if (!made) throw FileNotFoundException("Could not create $displayName")
    changed(parentDocumentId)
    return id(file)
  }

  override fun renameDocument(documentId: String, displayName: String): String {
    val from = existingBelowTop(documentId)
    val to = File(from.parentFile, checkedName(displayName))
    if (to.exists()) throw FileNotFoundException("$displayName already exists")
    if (!from.renameTo(to)) throw FileNotFoundException("Could not rename to $displayName")
    changed(id(from.parentFile!!))
    return id(to)
  }

  override fun deleteDocument(documentId: String) {
    val file = existingBelowTop(documentId)
    if (!deleteTree(file)) throw FileNotFoundException("Could not delete ${file.name}")
    revokeDocumentPermission(documentId)
    changed(id(file.parentFile!!))
  }

  override fun isChildDocument(parentDocumentId: String, documentId: String): Boolean =
    try {
      val parent = file(parentDocumentId)
      val child = file(documentId)
      child != parent && child.startsWith(parent)
    } catch (e: FileNotFoundException) {
      false
    }

  private fun existingBelowTop(id: String): File {
    val file = file(id)
    if (id == TOP || !file.exists()) throw FileNotFoundException("No such document")
    return file
  }

  /** Removes a link inside the folder as the link, never what it leads to. */
  private fun deleteTree(file: File): Boolean {
    val isLink = java.nio.file.Files.isSymbolicLink(file.toPath())
    if (!isLink && file.isDirectory) file.listFiles().orEmpty().forEach { deleteTree(it) }
    return file.delete()
  }

  /**
   * The names the app refuses as well (`project::validate_project_relative_path`):
   * a leading dash would read as an option on a compiler's command line.
   */
  private fun checkedName(name: String): String {
    val bad = name.isBlank() || name.startsWith(".") || name.startsWith("-") ||
      name.any { it == '/' || it == '\\' || it.isISOControl() }
    if (bad) throw FileNotFoundException("This name cannot be used in Typeward: $name")
    return name
  }

  private fun freeName(parent: File, name: String): File {
    val plain = File(parent, name)
    if (!plain.exists()) return plain
    val extension = plain.extension.let { if (it.isEmpty()) "" else ".$it" }
    return generateSequence(2) { it + 1 }
      .map { File(parent, "${plain.nameWithoutExtension} ($it)$extension") }
      .first { !it.exists() }
  }
}
