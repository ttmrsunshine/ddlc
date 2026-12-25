# This file is part of the web player for Doki Doki Encore. It isn't part of the mod.
#
# The game on phones and tablets: a textbox that's one and a half times as big,
# and the buttons of the quick menu behind a little button in the corner. The
# rest of it is in renpy/ddlc_web.py.

init -999 python:
    import renpy.ddlc_web as web_port

    # The mod looks for the archives of DDLC. Their files are here, but as they are.
    for i in ("audio", "images", "fonts"):
        if i not in config.archives:
            config.archives.append(i)

# This comes after the values in gui.rpy, and before the styles that use them.
init -2 python:
    if renpy.variant("mobile"):

        # The textbox.
        gui.text_size = 36
        gui.name_text_size = 34
        gui.textbox_height = 273
        gui.namebox_width = 236
        gui.namebox_height = 55
        gui.name_xpos = 196
        gui.name_ypos = -1
        gui.dialogue_xpos = 82
        gui.dialogue_ypos = 91
        gui.dialogue_width = 1116
        gui.text_xpos = 82
        gui.text_ypos = 91
        gui.text_width = 1116

        # Choices.
        gui.choice_button_width = 640
        gui.choice_button_borders = Borders(60, 10, 60, 10)
        gui.choice_button_text_size = 34
        gui.choice_spacing = 26

        # The menus: the same, with more room for fingers.
        gui.navigation_xpos = 54
        gui.navigation_spacing = 8
        gui.navigation_button_height = 48
        gui.navigation_button_text_size = 34
        gui.page_button_height = 52
        gui.page_button_borders = Borders(20, 4, 20, 4)
        gui.page_button_text_size = 32
        gui.slot_button_text_size = 15
        gui.pref_button_spacing = 12
        gui.check_button_text_size = 29
        gui.radio_button_text_size = 29
        gui.confirm_button_height = 60
        gui.confirm_button_borders = Borders(30, 4, 30, 4)

style window:
    variant "mobile"
    background Transform("mod_assets/gui/encoretextbox.png", zoom=1.5, xalign=0.5, yalign=1.0)

style window_monika:
    variant "mobile"
    background Transform("gui/textbox_monika.png", zoom=1.5, xalign=0.5, yalign=1.0)

style window_encore:
    variant "mobile"
    background Transform("mod_assets/gui/encoretextbox.png", zoom=1.5, xalign=0.5, yalign=1.0)

style confirm_prompt_text:
    variant "mobile"
    size 30

style pref_label_text:
    variant "mobile"
    size 28

style slider:
    variant "mobile"
    ysize 40
    base_bar Frame("gui/mobile/slider.png", tile=False)
    thumb Transform("gui/slider/horizontal_hover_thumb.png", zoom=2.2)

init python:
    if renpy.variant("mobile"):
        config.overlay_screens.append("web_mobile_menu")

# The small one inside the textbox isn't needed.
screen quick_menu():
    variant "mobile"

screen web_mobile_menu():
    zorder 100

    if web_port.mobile.is_shown():

        if not web_port.mobile.open:

            button:
                style "web_mobile_button"
                xpos 1132 ypos 0
                xysize (148, 136)
                action SetField(web_port.mobile, "open", True)
                add "gui/mobile/open@2.png" xpos 43 ypos 42

        else:

            button:
                style "web_mobile_button"
                xpos 1132 ypos 0
                xysize (148, 136)
                action SetField(web_port.mobile, "open", False)
                add "gui/mobile/close@2.png" xpos 33 ypos 32

            hbox:
                xalign 0.5
                spacing 13

                for label, name in ((_("History"), "history"), (_("Save"), "save"), (_("Load"), "load"), (_("Settings"), "settings")):
                    button:
                        style "web_mobile_tab"
                        action Function(web_port.open_menu, name)
                        text label style "web_mobile_tab_text"

            button:
                style "web_mobile_button"
                xpos 1157 ypos 232
                xysize (100, 100)
                action Function(web_port.mobile.skip)
                add ("gui/mobile/skip_on@2.png" if web_port.mobile.is_skipping() else "gui/mobile/skip@2.png")

            button:
                style "web_mobile_button"
                xpos 1157 ypos 347
                xysize (100, 100)
                action Preference("auto-forward", "toggle")
                add ("gui/mobile/auto_on@2.png" if preferences.afm_enable else "gui/mobile/auto@2.png")

style web_mobile_button is empty:
    activate_sound gui.activate_sound

style web_mobile_tab is web_mobile_button:
    xysize (169, 78)
    background "gui/mobile/tab@2.png"
    activate_background "gui/mobile/tab_on@2.png"

style web_mobile_tab_text is default:
    font "gui/font/Aller_Rg.ttf"
    size 33
    color "#522"
    activate_color "#fff"
    outlines []
    xalign 0.5
    ypos 20

# Some ways through the story ask for these before they have been set. The game
# would stop with an error.
default conflicting_hangout = False
default day3_hallway = ""
default girl_to_check = ""
default is_love_poem = False
default m_woke = False
default neutral_split_n = False
default neutral_split_y = False
default poem_giver = ""
default real_choice = ""
default same_hangout = False
