package com.typeward.app

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.Executors

@InvokeArg
class ReceiveArgs {
  lateinit var uri: String
  lateinit var dest: String
  var maxBytes: Long = 0
}

@InvokeArg
class DeliverArgs {
  lateinit var source: String
  lateinit var uri: String
}

@InvokeArg
class ShareArgs {
  lateinit var path: String
}

private const val LOCAL_NETWORK = "localNetwork"

/**
 * Copies files between the app and `content://` addresses, and asks for access
 * to the home network. Only Rust calls it (src-tauri/src/android.rs), which also
 * decides on names, limits and what may leave the app: no capability grants
 * these commands to the web view.
 */
@TauriPlugin(
  permissions = [
    Permission(strings = [Manifest.permission.ACCESS_LOCAL_NETWORK], alias = LOCAL_NETWORK)
  ]
)
class DeviceFilesPlugin(private val activity: Activity) : Plugin(activity) {
  // Commands arrive on the main thread, and an app that keeps its files on a
  // server can take minutes to deliver one.
  private val worker = Executors.newCachedThreadPool()

  private fun inBackground(invoke: Invoke, work: () -> JSObject?) {
    worker.execute {
      try {
        // Without an argument Rust gets the `null` that it reads as "nothing".
        work()?.let { invoke.resolve(it) } ?: invoke.resolve()
      } catch (e: Exception) {
        // Another app's code runs behind an address, and it can throw anything.
        invoke.reject(e.message ?: "The app that holds the file did not answer.")
      }
    }
  }

  @Command
  fun receive(invoke: Invoke) {
    val args = invoke.parseArgs(ReceiveArgs::class.java)
    inBackground(invoke) {
      val uri = Uri.parse(args.uri)
      // Android reads "10@name" as the provider of another user and finds the
      // same one for "0@name", so the name counts without that part.
      val authority = uri.authority.orEmpty().substringAfterLast('@')
      val result = JSObject()
      if (authority == ProjectsProvider.authority(activity)) {
        val file = ProjectsProvider.fileFor(activity, DocumentsContract.getDocumentId(uri))
        result.put("name", file.name)
        result.put("path", file.path)
        return@inBackground result
      }
      // Our own files are not an "other app". An intent could otherwise have us
      // read them with our rights and treat them as handed over.
      if (uri.scheme != "content" || authority.startsWith(activity.packageName)) {
        throw IOException("This is not a file from another app.")
      }
      val dest = File(args.dest)
      try {
        val input = activity.contentResolver.openInputStream(uri)
          ?: throw FileNotFoundException("The app that holds the file did not hand it over.")
        input.use { from -> FileOutputStream(dest).use { copy(from, it, args.maxBytes) } }
      } catch (e: Exception) {
        dest.delete()
        throw e
      }
      result.put("name", displayName(uri))
      result
    }
  }

  @Command
  fun deliver(invoke: Invoke) {
    val args = invoke.parseArgs(DeliverArgs::class.java)
    inBackground(invoke) {
      val uri = Uri.parse(args.uri)
      // Opening the file for writing empties it, and here it is the source too.
      if (isProjectFile(uri, File(args.source))) return@inBackground null
      // The picker has already made an empty document. A file that the user chose
      // to replace must survive a failure to open it, so one of unknown size stays.
      val isNew = query(uri, OpenableColumns.SIZE) == "0"
      try {
        FileInputStream(args.source).use { from ->
          openForWriting(uri).use { copy(from, it, Long.MAX_VALUE) }
        }
      } catch (e: Exception) {
        if (isNew) {
          runCatching { DocumentsContract.deleteDocument(activity.contentResolver, uri) }
        }
        throw e
      }
      null
    }
  }

  private fun isProjectFile(uri: Uri, file: File) =
    uri.authority == ProjectsProvider.authority(activity) &&
      ProjectsProvider.fileFor(activity, DocumentsContract.getDocumentId(uri)) == file.canonicalFile

  @Command
  fun share(invoke: Invoke) {
    val args = invoke.parseArgs(ShareArgs::class.java)
    val file = File(args.path)
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
    val send = Intent(Intent.ACTION_SEND)
      .setType("application/pdf")
      .putExtra(Intent.EXTRA_STREAM, uri)
      .putExtra(Intent.EXTRA_SUBJECT, file.nameWithoutExtension)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The sheet previews what is in the clip, and the grant reaches it that way.
    send.clipData = ClipData.newRawUri(file.name, uri)
    activity.startActivity(Intent.createChooser(send, null))
    invoke.resolve()
  }

  /** Resolves to whether the app may connect to devices in the home network. */
  @Command
  fun allowLocalNetwork(invoke: Invoke) {
    if (mayUseLocalNetwork()) localNetworkAnswered(invoke)
    else requestPermissionForAlias(LOCAL_NETWORK, invoke, "localNetworkAnswered")
  }

  @PermissionCallback
  fun localNetworkAnswered(invoke: Invoke) {
    invoke.resolve(JSObject().put("allowed", mayUseLocalNetwork()))
  }

  /** Android 16 and older have no such permission and let every app connect. */
  private fun mayUseLocalNetwork() = Build.VERSION.SDK_INT < 37 ||
    activity.checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) ==
    PackageManager.PERMISSION_GRANTED

  /** Truncating is optional for a provider, so the plain mode is the fallback. */
  private fun openForWriting(uri: Uri): OutputStream {
    val resolver = activity.contentResolver
    val out = try {
      resolver.openOutputStream(uri, "wt")
    } catch (e: FileNotFoundException) {
      resolver.openOutputStream(uri, "w")
    } catch (e: IllegalArgumentException) {
      resolver.openOutputStream(uri, "w")
    }
    return out ?: throw IOException("The chosen place cannot be written to.")
  }

  private fun copy(from: InputStream, to: OutputStream, maxBytes: Long) {
    val buffer = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
      val read = from.read(buffer)
      if (read < 0) break
      total += read
      if (total > maxBytes) {
        throw IOException("This file is too large (over ${maxBytes / (1024 * 1024)} MB).")
      }
      to.write(buffer, 0, read)
    }
    to.flush()
  }

  private fun displayName(uri: Uri): String {
    val name = query(uri, OpenableColumns.DISPLAY_NAME) ?: uri.lastPathSegment.orEmpty()
    if (name.contains('.')) return name
    val type = activity.contentResolver.getType(uri)
    val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(type) ?: return name
    return "$name.$extension"
  }

  private fun query(uri: Uri, column: String): String? = runCatching {
    activity.contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
      if (it.moveToFirst() && !it.isNull(0)) it.getString(0) else null
    }
  }.getOrNull()
}
