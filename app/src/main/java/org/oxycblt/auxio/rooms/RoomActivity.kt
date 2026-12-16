/*
 * Copyright (c) 2026 Best Music project
 * RoomActivity.kt is part of Pulse, a fork of Auxio.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

package org.oxycblt.auxio.rooms

import android.annotation.SuppressLint
import android.content.DialogInterface
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.util.TypedValue
import android.view.LayoutInflater
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.recyclerview.widget.ItemTouchHelper
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.checkbox.MaterialCheckBox
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.slider.Slider
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject
import kotlinx.coroutines.launch
import org.oxycblt.auxio.R
import org.oxycblt.auxio.databinding.ActivityRoomBinding
import org.oxycblt.auxio.databinding.ItemRoomQueueBinding
import org.oxycblt.auxio.music.MusicRepository
import org.oxycblt.auxio.music.resolve
import org.oxycblt.auxio.music.resolveNames
import org.oxycblt.auxio.ui.UISettings
import org.oxycblt.auxio.util.isNight
import org.oxycblt.musikr.Song

/** The Rooms screen: create or join a room, then listen and control it together. */
@AndroidEntryPoint
class RoomActivity : AppCompatActivity() {
    @Inject lateinit var uiSettings: UISettings
    @Inject lateinit var musicRepository: MusicRepository

    private lateinit var binding: ActivityRoomBinding
    private lateinit var discovery: RoomDiscovery
    private lateinit var saved: SavedSongs
    private val prefs by lazy { getSharedPreferences("rooms", MODE_PRIVATE) }
    private val queueAdapter = QueueAdapter()
    private val ticker = Handler(Looper.getMainLooper())
    private var inRoom: RoomUi.InRoom? = null
    private var searching = false
    private var started = false
    private var seeking = false

    private val tick =
        object : Runnable {
            override fun run() {
                updateProgress()
                ticker.postDelayed(this, 500)
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AppCompatDelegate.setDefaultNightMode(uiSettings.theme)
        setTheme(
            if (isNight && uiSettings.useBlackTheme) uiSettings.accent.blackTheme
            else uiSettings.accent.theme
        )
        binding = ActivityRoomBinding.inflate(layoutInflater)
        setContentView(binding.root)
        RoomSession.init(this)
        discovery = RoomDiscovery(this)
        saved = SavedSongs(this)

        binding.roomToolbar.setNavigationOnClickListener { finish() }
        binding.roomToolbar.setOnMenuItemClickListener(::onMenuItem)
        binding.roomNameInput.setText(
            prefs.getString("name", null)?.takeIf { it != Build.MODEL } ?: defaultName()
        )
        binding.roomCreate.setOnClickListener { createDialog() }
        binding.roomJoinAddress.setOnClickListener { addressDialog() }
        binding.roomJoinCode.setOnClickListener { codeDialog(null) }
        binding.roomShare.setOnClickListener { shareInvite() }
        binding.roomSaved.setOnClickListener { savedDialog() }

        binding.roomPlay.setOnClickListener { ifAllowed({ it.play }) { RoomSession.togglePlay() } }
        binding.roomPrev.setOnClickListener { ifAllowed({ it.skip }) { RoomSession.prev() } }
        binding.roomNext.setOnClickListener { ifAllowed({ it.skip }) { RoomSession.next() } }
        binding.roomAdd.setOnClickListener { ifAllowed({ it.add }) { addSongsDialog() } }
        binding.roomPeople.setOnClickListener { peopleDialog() }
        binding.roomSave.setOnClickListener { toggleSaved() }
        binding.roomSeek.addOnSliderTouchListener(
            object : Slider.OnSliderTouchListener {
                override fun onStartTrackingTouch(slider: Slider) {
                    seeking = true
                }

                override fun onStopTrackingTouch(slider: Slider) {
                    seeking = false
                    RoomSession.seek(slider.value.toLong())
                }
            }
        )

        binding.roomQueue.layoutManager = LinearLayoutManager(this)
        binding.roomQueue.adapter = queueAdapter
        queueAdapter.touchHelper.attachToRecyclerView(binding.roomQueue)

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) { RoomSession.ui.collect(::render) }
        }
        if (savedInstanceState == null) handleInvite(intent)
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        handleInvite(intent)
    }

    /** Opened from an invite link: offer to join that room. */
    private fun handleInvite(intent: android.content.Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "pulse") return
        val code = RoomSignal.parse(data.toString()) ?: return
        if (RoomSession.active) return
        binding.root.post { codeDialog(code) }
    }

    override fun onResume() {
        super.onResume()
        // Opened straight from an invite link, the library may not be loaded yet: start the
        // music service the same way the main screen does, which loads it.
        if (musicRepository.library == null) {
            try {
                startService(
                    android.content.Intent(this, org.oxycblt.auxio.AuxioService::class.java)
                        .setAction(org.oxycblt.auxio.AuxioService.ACTION_START)
                        .putExtra(
                            org.oxycblt.auxio.AuxioService.INTENT_KEY_START_ID,
                            org.oxycblt.auxio.IntegerTable.START_ID_ACTIVITY,
                        )
                )
            } catch (e: Exception) {
                // background start refused; the main screen will load it next time
            }
        }
    }

    override fun onStart() {
        super.onStart()
        started = true
        ticker.post(tick)
        if (RoomSession.ui.value is RoomUi.Idle) startSearch()
    }

    override fun onStop() {
        super.onStop()
        started = false
        ticker.removeCallbacks(tick)
        stopSearch()
    }

    // ---- state ----

    private fun render(ui: RoomUi) {
        when (ui) {
            is RoomUi.Idle -> showLobby()
            is RoomUi.Connecting -> {
                showRoomView()
                inRoom = null
                binding.roomToolbar.title = ui.label
                binding.roomInfo.setText(R.string.lng_room_connecting)
                binding.roomShare.visibility = View.GONE
                binding.roomNowTitle.setText(R.string.lng_room_connecting)
                binding.roomNowArtist.text = ""
                binding.roomNowOwner.text = ""
                setMenu(R.string.lbl_room_leave)
                queueAdapter.submit(null)
            }
            is RoomUi.InRoom -> showRoom(ui)
            is RoomUi.Ended -> {
                showLobby()
                MaterialAlertDialogBuilder(this)
                    .setTitle(R.string.lbl_rooms)
                    .setMessage(ui.reason)
                    .setPositiveButton(R.string.lbl_ok, null)
                    .show()
                RoomSession.dismissEnded()
            }
        }
    }

    private fun showLobby() {
        inRoom = null
        binding.roomLobby.visibility = View.VISIBLE
        binding.roomInroom.visibility = View.GONE
        binding.roomToolbar.setTitle(R.string.lbl_rooms)
        binding.roomToolbar.menu.clear()
        if (started) startSearch()
    }

    private fun showRoomView() {
        stopSearch()
        binding.roomLobby.visibility = View.GONE
        binding.roomInroom.visibility = View.VISIBLE
    }

    private fun showRoom(ui: RoomUi.InRoom) {
        showRoomView()
        inRoom = ui
        val st = ui.state
        binding.roomToolbar.title = st.roomName
        setMenu(if (ui.isHost) R.string.lbl_room_end else R.string.lbl_room_leave)
        val hostName = st.member(HOST_ID)?.name ?: "?"
        val lanInfo = getString(R.string.lng_room_host_info, ui.pin, ui.address ?: "?")
        binding.roomInfo.text =
            when {
                ui.isHost && ui.code != null ->
                    lanInfo + "\n" +
                        if (ui.online) getString(R.string.lng_room_online_ready, ui.code)
                        else getString(R.string.lng_room_online_waiting)
                ui.isHost -> lanInfo
                ui.remote -> getString(R.string.lng_room_member_info_online, hostName)
                else -> getString(R.string.lng_room_member_info, hostName)
            }
        binding.roomShare.visibility =
            if (ui.isHost && ui.code != null) View.VISIBLE else View.GONE
        binding.roomShare.isEnabled = ui.online

        val cur = st.current
        if (cur == null) {
            binding.roomNowTitle.setText(R.string.lng_room_queue_empty)
            binding.roomNowArtist.text = ""
            binding.roomNowOwner.text = ""
        } else {
            binding.roomNowTitle.text = cur.title
            binding.roomNowArtist.text = cur.artist
            binding.roomNowOwner.text = getString(R.string.lng_room_added_by, nameOf(ui, cur.owner))
        }
        binding.roomPlay.setIconResource(if (st.playing) R.drawable.ic_pause_24 else R.drawable.ic_play_24)
        binding.roomSave.setIconResource(
            if (cur != null && saved.contains(cur.title, cur.artist)) R.drawable.ic_favorite_24
            else R.drawable.ic_favorite_border_24
        )
        // Show what you can't do as dimmed; tapping explains why.
        binding.roomPlay.alpha = if (ui.can { it.play }) 1f else 0.4f
        binding.roomPrev.alpha = if (ui.can { it.skip }) 1f else 0.4f
        binding.roomNext.alpha = if (ui.can { it.skip }) 1f else 0.4f
        binding.roomAdd.isEnabled = ui.can { it.add }
        binding.roomSeek.isEnabled = ui.can { it.play } && cur != null
        queueAdapter.submit(ui)
        updateProgress()
    }

    private fun updateProgress() {
        val ui = inRoom ?: return
        val cur = ui.state.current
        val dur = cur?.durationMs ?: 0
        val pos = if (cur == null) 0 else ui.state.positionAt(RoomSession.hostNow()).coerceIn(0, maxOf(0, dur))
        binding.roomTimePos.text = formatTime(pos)
        binding.roomTimeDur.text = formatTime(dur)
        if (!seeking) {
            binding.roomSeek.valueTo = maxOf(1f, dur.toFloat())
            binding.roomSeek.value = pos.toFloat().coerceIn(0f, binding.roomSeek.valueTo)
        }
    }

    private fun setMenu(title: Int) {
        val menu = binding.roomToolbar.menu
        menu.clear()
        menu.add(0, MENU_LEAVE, 0, title).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
    }

    private fun onMenuItem(item: MenuItem): Boolean {
        if (item.itemId != MENU_LEAVE) return false
        if (inRoom?.isHost == true) {
            MaterialAlertDialogBuilder(this)
                .setMessage(R.string.lng_room_end_confirm)
                .setPositiveButton(R.string.lbl_room_end) { _, _ -> RoomSession.leave() }
                .setNegativeButton(R.string.lbl_cancel, null)
                .show()
        } else {
            RoomSession.leave()
        }
        return true
    }

    private fun ifAllowed(check: (Perms) -> Boolean, action: () -> Unit) {
        val ui = inRoom ?: return
        if (ui.can(check)) action() else toast(getString(R.string.lng_room_no_permission))
    }

    private fun nameOf(ui: RoomUi.InRoom, memberId: String) =
        if (memberId == ui.myId) getString(R.string.lng_room_you)
        else ui.state.member(memberId)?.name ?: "?"

    // ---- lobby ----

    private fun myName(): String? {
        val name = binding.roomNameInput.text?.toString()?.trim().orEmpty()
        if (name.isEmpty()) {
            binding.roomNameInput.error = getString(R.string.lbl_room_your_name)
            return null
        }
        prefs.edit().putString("name", name).apply()
        return name
    }

    private fun startSearch() {
        if (searching) return
        searching = true
        discovery.search { rooms -> showNearby(rooms) }
    }

    private fun stopSearch() {
        if (!searching) return
        searching = false
        discovery.stopSearching()
    }

    private fun showNearby(rooms: List<NearbyRoom>) {
        val list = binding.roomNearbyList
        list.removeAllViews()
        binding.roomNearbyEmpty.visibility = if (rooms.isEmpty()) View.VISIBLE else View.GONE
        rooms.forEach { room ->
            val row =
                TextView(this).apply {
                    text = room.name
                    setTextAppearance(com.google.android.material.R.style.TextAppearance_Material3_BodyLarge)
                    setPadding(dp(8), dp(14), dp(8), dp(14))
                    setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.ic_rooms_24, 0, 0, 0)
                    compoundDrawablePadding = dp(16)
                    setBackgroundResource(selectableBackground())
                    setOnClickListener { pinDialog(room.address, room.port, room.name) }
                }
            list.addView(row)
        }
    }

    /** The phone's own name (Settings > About phone), falling back to the model. */
    private fun defaultName(): String =
        android.provider.Settings.Global.getString(contentResolver, "device_name")
            ?.takeIf { it.isNotBlank() }
            ?: Build.MODEL.replaceFirstChar { it.uppercase() }

    private fun createDialog() {
        val name = myName() ?: return
        val (layout, field) = textField(getString(R.string.lbl_room_name), "$name's room")
        val online =
            com.google.android.material.materialswitch.MaterialSwitch(this).apply {
                setText(R.string.lbl_room_online)
                isChecked = prefs.getBoolean("online", false)
                setPadding(0, dp(12), 0, 0)
            }
        val onlineDesc =
            TextView(this).apply {
                setText(R.string.lng_room_online_desc)
                setTextAppearance(
                    com.google.android.material.R.style.TextAppearance_Material3_BodySmall
                )
            }
        val box =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                addView(layout)
                addView(online)
                addView(onlineDesc)
            }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.lbl_room_create)
            .setView(padded(box))
            .setPositiveButton(R.string.lbl_room_create) { _, _ ->
                val roomName = field.text?.toString()?.trim().orEmpty().ifEmpty { "$name's room" }
                prefs.edit().putBoolean("online", online.isChecked).apply()
                RoomSession.create(this, roomName, name, online.isChecked)
            }
            .setNegativeButton(R.string.lbl_cancel, null)
            .show()
    }

    private fun pinDialog(address: String, port: Int, title: String) {
        val name = myName() ?: return
        val (layout, field) =
            textField(getString(R.string.lbl_room_pin), "", InputType.TYPE_CLASS_NUMBER)
        MaterialAlertDialogBuilder(this)
            .setTitle(title)
            .setView(padded(layout))
            .setPositiveButton(R.string.lbl_room_join) { _, _ ->
                RoomSession.join(this, address, port, field.text?.toString()?.trim().orEmpty(), name)
            }
            .setNegativeButton(R.string.lbl_cancel, null)
            .show()
    }

    private fun addressDialog() {
        val name = myName() ?: return
        val (addrLayout, addr) =
            textField(
                getString(R.string.lbl_room_address),
                prefs.getString("lastAddress", "").orEmpty(),
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI,
            )
        val (pinLayout, pin) =
            textField(getString(R.string.lbl_room_pin), "", InputType.TYPE_CLASS_NUMBER)
        val box =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                addView(addrLayout)
                addView(pinLayout)
            }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.lbl_room_join_address)
            .setView(padded(box))
            .setPositiveButton(R.string.lbl_room_join) { _, _ ->
                val text = addr.text?.toString()?.trim().orEmpty()
                if (text.isEmpty()) return@setPositiveButton
                prefs.edit().putString("lastAddress", text).apply()
                val host = text.substringBeforeLast(':', text).removePrefix("[").removeSuffix("]")
                val port = text.substringAfterLast(':', "").toIntOrNull() ?: ROOM_DEFAULT_PORT
                RoomSession.join(this, host, port, pin.text?.toString()?.trim().orEmpty(), name)
            }
            .setNegativeButton(R.string.lbl_cancel, null)
            .show()
    }

    private fun codeDialog(prefill: String?) {
        val name = myName() ?: return
        val (layout, field) =
            textField(
                getString(R.string.lbl_room_code),
                prefill.orEmpty(),
                InputType.TYPE_CLASS_TEXT or
                    InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or
                    InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS,
            )
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.lbl_room_join_code)
            .setView(padded(layout))
            .setPositiveButton(R.string.lbl_room_join) { _, _ ->
                val code = RoomSignal.parse(field.text?.toString().orEmpty())
                if (code == null) toast(getString(R.string.lng_room_bad_code))
                else RoomSession.joinOnline(this, code, name)
            }
            .setNegativeButton(R.string.lbl_cancel, null)
            .show()
    }

    private fun shareInvite() {
        val ui = inRoom ?: return
        val code = ui.code ?: return
        val text =
            getString(R.string.lng_room_invite, ui.state.roomName, code, RoomSignal.link(code))
        val send =
            android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(android.content.Intent.EXTRA_TEXT, text)
            }
        startActivity(
            android.content.Intent.createChooser(send, getString(R.string.lbl_room_share))
        )
    }

    private fun savedDialog() {
        val list = saved.all()
        val builder = MaterialAlertDialogBuilder(this).setTitle(R.string.lbl_room_saved)
        if (list.isEmpty()) {
            builder.setMessage(R.string.lng_room_saved_empty)
        } else {
            builder.setItems(
                list.map { "${it.title}\n${it.artist} · ${it.from}" }.toTypedArray()
            ) { _, which ->
                val s = list[which]
                MaterialAlertDialogBuilder(this)
                    .setTitle(s.title)
                    .setMessage("${s.artist}\n${s.album}")
                    .setPositiveButton(R.string.lbl_ok, null)
                    .setNegativeButton(R.string.desc_remove_song) { _, _ -> saved.remove(s) }
                    .show()
            }
        }
        builder.setPositiveButton(R.string.lbl_ok, null).show()
    }

    // ---- in room ----

    private fun toggleSaved() {
        val ui = inRoom ?: return
        val cur = ui.state.current ?: return
        val nowSaved = saved.toggle(cur, ui.state.roomName)
        toast(if (nowSaved) getString(R.string.lng_room_saved, cur.title) else getString(R.string.lng_room_unsaved))
        showRoom(ui)
    }

    private fun addSongsDialog() {
        val library = musicRepository.library
        if (library == null || library.songs.isEmpty()) {
            toast(getString(R.string.lng_room_no_library))
            return
        }
        val all =
            library.songs
                .map { Triple(it, it.name.resolve(this), it.artists.resolveNames(this)) }
                .sortedBy { it.second.lowercase() }
        val selected = LinkedHashSet<Song>()
        var shown = all
        var dialog: AlertDialog? = null

        val listView = RecyclerView(this)
        listView.layoutManager = LinearLayoutManager(this)
        val adapter =
            object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
                override fun getItemCount() = shown.size

                override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
                    object :
                        RecyclerView.ViewHolder(
                            MaterialCheckBox(parent.context).apply {
                                layoutParams =
                                    RecyclerView.LayoutParams(
                                        ViewGroup.LayoutParams.MATCH_PARENT,
                                        ViewGroup.LayoutParams.WRAP_CONTENT,
                                    )
                                setPadding(dp(8), dp(6), dp(8), dp(6))
                                maxLines = 2
                            }
                        ) {}

                override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
                    val (song, title, artist) = shown[position]
                    val box = holder.itemView as MaterialCheckBox
                    box.setOnCheckedChangeListener(null)
                    box.text = "$title\n$artist"
                    box.isChecked = song in selected
                    box.setOnCheckedChangeListener { _, checked ->
                        if (checked) selected.add(song) else selected.remove(song)
                        dialog
                            ?.getButton(DialogInterface.BUTTON_POSITIVE)
                            ?.text = getString(R.string.lbl_room_add_n, selected.size)
                    }
                }
            }
        listView.adapter = adapter

        val (searchLayout, search) = textField(getString(R.string.lbl_room_search), "")
        search.doAfterTextChanged { text ->
            val q = text?.toString()?.trim()?.lowercase().orEmpty()
            shown =
                if (q.isEmpty()) all
                else all.filter { it.second.lowercase().contains(q) || it.third.lowercase().contains(q) }
            adapter.notifyDataSetChanged()
        }
        val box =
            LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                addView(searchLayout)
                addView(
                    listView,
                    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(380)),
                )
            }
        dialog =
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.lbl_room_add_songs)
                .setView(padded(box))
                .setPositiveButton(getString(R.string.lbl_room_add_n, 0)) { _, _ ->
                    if (selected.isNotEmpty()) RoomSession.addSongs(this, selected.toList())
                }
                .setNegativeButton(R.string.lbl_cancel, null)
                .show()
    }

    private fun peopleDialog() {
        val ui = inRoom ?: return
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        var dialog: AlertDialog? = null
        ui.state.members.forEach { m ->
            val label =
                when {
                    m.isHost && m.id == ui.myId -> "${m.name} (${getString(R.string.lbl_room_host)}, ${getString(R.string.lng_room_you)})"
                    m.isHost -> "${m.name} (${getString(R.string.lbl_room_host)})"
                    m.id == ui.myId -> "${m.name} (${getString(R.string.lng_room_you)})"
                    else -> m.name
                }
            box.addView(
                TextView(this).apply {
                    text = label
                    setTextAppearance(com.google.android.material.R.style.TextAppearance_Material3_TitleMedium)
                    setPadding(0, dp(12), 0, dp(4))
                }
            )
            if (m.isHost) return@forEach
            if (ui.isHost) {
                // The host decides what each person may do.
                val switches =
                    listOf(
                        R.string.lbl_room_perm_play to m.perms.play,
                        R.string.lbl_room_perm_skip to m.perms.skip,
                        R.string.lbl_room_perm_add to m.perms.add,
                        R.string.lbl_room_perm_order to m.perms.order,
                    ).map { (text, on) ->
                        MaterialSwitch(this).apply {
                            setText(text)
                            isChecked = on
                            box.addView(this)
                        }
                    }
                switches.forEach { sw ->
                    sw.setOnCheckedChangeListener { _, _ ->
                        RoomSession.setPerms(
                            m.id,
                            Perms(
                                play = switches[0].isChecked,
                                skip = switches[1].isChecked,
                                add = switches[2].isChecked,
                                order = switches[3].isChecked,
                            ),
                        )
                    }
                }
                box.addView(
                    com.google.android.material.button.MaterialButton(
                        this,
                        null,
                        androidx.appcompat.R.attr.borderlessButtonStyle,
                    ).apply {
                        setText(R.string.lbl_room_remove_person)
                        setOnClickListener {
                            RoomSession.kick(m.id)
                            dialog?.dismiss()
                        }
                    }
                )
            } else {
                // Members see what each person is allowed to do.
                val can =
                    listOfNotNull(
                        R.string.lbl_room_perm_play.takeIf { m.perms.play },
                        R.string.lbl_room_perm_skip.takeIf { m.perms.skip },
                        R.string.lbl_room_perm_add.takeIf { m.perms.add },
                        R.string.lbl_room_perm_order.takeIf { m.perms.order },
                    ).joinToString(" · ") { getString(it) }
                box.addView(
                    TextView(this).apply {
                        text = can.ifEmpty { "—" }
                        setTextAppearance(com.google.android.material.R.style.TextAppearance_Material3_BodySmall)
                    }
                )
            }
        }
        dialog =
            MaterialAlertDialogBuilder(this)
                .setTitle("${getString(R.string.lbl_room_people)} (${ui.state.members.size})")
                .setView(ScrollView(this).apply { addView(padded(box)) })
                .setPositiveButton(R.string.lbl_ok, null)
                .show()
    }

    // ---- queue list ----

    private inner class QueueAdapter : RecyclerView.Adapter<QueueAdapter.Holder>() {
        private var ui: RoomUi.InRoom? = null
        private var items: MutableList<QueueItem> = mutableListOf()
        private var pending: RoomUi.InRoom? = null
        private var dragging = false
        private var dragFrom = -1
        private var dragTo = -1

        inner class Holder(val b: ItemRoomQueueBinding) : RecyclerView.ViewHolder(b.root)

        val touchHelper =
            ItemTouchHelper(
                object : ItemTouchHelper.SimpleCallback(ItemTouchHelper.UP or ItemTouchHelper.DOWN, 0) {
                    override fun isLongPressDragEnabled() = false

                    override fun onMove(
                        rv: RecyclerView,
                        from: RecyclerView.ViewHolder,
                        to: RecyclerView.ViewHolder,
                    ): Boolean {
                        val a = from.bindingAdapterPosition
                        val b = to.bindingAdapterPosition
                        if (a < 0 || b < 0) return false
                        if (dragFrom < 0) dragFrom = a
                        dragTo = b
                        items.add(b, items.removeAt(a))
                        notifyItemMoved(a, b)
                        return true
                    }

                    override fun onSwiped(holder: RecyclerView.ViewHolder, direction: Int) {}

                    override fun clearView(rv: RecyclerView, holder: RecyclerView.ViewHolder) {
                        super.clearView(rv, holder)
                        if (dragFrom >= 0 && dragTo >= 0 && dragFrom != dragTo) {
                            RoomSession.move(dragFrom, dragTo)
                        }
                        dragFrom = -1
                        dragTo = -1
                        dragging = false
                        pending?.let { submit(it) }
                        pending = null
                    }
                }
            )

        @SuppressLint("NotifyDataSetChanged")
        fun submit(newUi: RoomUi.InRoom?) {
            if (dragging) {
                pending = newUi
                return
            }
            ui = newUi
            items = newUi?.state?.queue?.toMutableList() ?: mutableListOf()
            notifyDataSetChanged()
        }

        override fun getItemCount() = items.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            Holder(ItemRoomQueueBinding.inflate(LayoutInflater.from(parent.context), parent, false))

        @SuppressLint("ClickableViewAccessibility")
        override fun onBindViewHolder(holder: Holder, position: Int) {
            val u = ui ?: return
            val item = items[position]
            val b = holder.b
            val currentId = u.state.current?.id
            val playedIds = u.state.queue.take(u.state.index).map { it.id }.toSet()
            b.queueTitle.text = item.title
            b.queueTitle.setTypeface(null, if (item.id == currentId) Typeface.BOLD else Typeface.NORMAL)
            b.queueTitle.setTextColor(
                if (item.id == currentId) themeColor(androidx.appcompat.R.attr.colorPrimary)
                else themeColor(android.R.attr.textColorPrimary)
            )
            b.queueSub.text =
                "${item.artist} · ${getString(R.string.lng_room_added_by, nameOf(u, item.owner))}"
            b.root.alpha = if (item.id in playedIds) 0.5f else 1f

            val canOrder = u.can { it.order }
            b.queueHandle.visibility = if (canOrder) View.VISIBLE else View.INVISIBLE
            b.queueHandle.setOnTouchListener { _, ev ->
                if (ev.actionMasked == MotionEvent.ACTION_DOWN && canOrder) {
                    dragging = true
                    touchHelper.startDrag(holder)
                }
                false
            }
            b.queueRemove.visibility =
                if (canOrder || item.owner == u.myId) View.VISIBLE else View.GONE
            b.queueRemove.setOnClickListener { RoomSession.remove(item.id) }
            b.root.setOnClickListener { ifAllowed({ it.skip }) { RoomSession.jump(item.id) } }
        }
    }

    // ---- small helpers ----

    private fun textField(
        hint: String,
        value: String,
        type: Int = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES,
    ): Pair<TextInputLayout, TextInputEditText> {
        val layout = TextInputLayout(this).apply { this.hint = hint }
        val field =
            TextInputEditText(layout.context).apply {
                setText(value)
                inputType = type
                isSingleLine = true
            }
        layout.addView(field)
        return layout to field
    }

    private fun padded(view: View) =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(8), dp(24), 0)
            addView(view)
        }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun selectableBackground(): Int {
        val tv = TypedValue()
        theme.resolveAttribute(android.R.attr.selectableItemBackground, tv, true)
        return tv.resourceId
    }

    private fun themeColor(attr: Int): Int {
        val tv = TypedValue()
        theme.resolveAttribute(attr, tv, true)
        return if (tv.resourceId != 0) getColor(tv.resourceId) else tv.data
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()

    private fun formatTime(ms: Long): String {
        val s = ms / 1000
        return "%d:%02d".format(s / 60, s % 60)
    }

    private companion object {
        const val MENU_LEAVE = 1
    }
}
