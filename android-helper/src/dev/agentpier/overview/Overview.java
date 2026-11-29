package dev.agentpier.overview;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeoutException;

/**
 * AgentPier's UI overview helper: prints the accessibility nodes of the window in front
 * once and ends. It runs on a device as the shell user, like `uiautomator dump`:
 *
 * <pre>
 *   CLASSPATH=/data/local/tmp/agentpier-overview.dex \
 *     app_process / dev.agentpier.overview.Overview 1 &lt;quietMs&gt; &lt;maxWaitMs&gt;
 * </pre>
 *
 * It connects a UiAutomation the way `uiautomator` does (UiAutomationShellWrapper), waits
 * until no accessibility event arrived for `quietMs` (at most `maxWaitMs`; 0 does not
 * wait), walks the tree as uiautomator's AccessibilityNodeInfoDumper does (children that
 * are not visible to the user are left out, bounds are cut to the display) and writes
 *
 * <pre>
 *   agentpier-overview 1 &lt;bytes&gt;\n
 *   {"settled":true,"waitedMs":0,"truncated":false,"nodes":[{…},…]}
 * </pre>
 *
 * A node carries the attributes of a uiautomator dump under their names there (`text`,
 * `resource-id`, `class`, `package`, `content-desc`, `hint`; `bounds` as four numbers);
 * an empty text is left out, a flag is present only when it is true, and `enabled` only
 * when it is false. Server and helper are one unit: the first argument and the first
 * line carry the protocol version, and overview-helper.js refuses any other.
 *
 * What `uiautomator dump` costs and this does not: its fixed wait for one second without
 * an event, and the 0.8 s its runtime takes to shut down. Everything is bounded: the
 * wait, the nodes, the depth, the length of a text and of the whole answer, and the life
 * of the process. The hidden constructors are reached by reflection, as there is no
 * public way to a UiAutomation without an instrumentation.
 */
public final class Overview {
    static final int PROTOCOL = 1;
    static final int MAX_NODES = 5000;
    static final int MAX_DEPTH = 200;
    static final int MAX_TEXT = 4096;
    static final int MAX_CHARS = 1 << 20;
    static final long MAX_QUIET_MS = 10000;
    static final long MAX_WAIT_MS = 60000;
    /** How long the window in front may take to be known after the connection. */
    static final long WINDOW_MS = 1000;
    /** How long the process may live beyond its wait. */
    static final long GRACE_MS = 10000;
    // UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES: a screen reader the owner
    // enabled on the device keeps running (uiautomator's own connection suspends it).
    static final int CONNECT_FLAGS = 1;

    private final StringBuilder out = new StringBuilder(1 << 16);
    private final Rect screen = new Rect();
    private int nodes;
    private boolean truncated;

    public static void main(String[] args) {
        int code = 1;
        try {
            code = new Overview().run(args);
        } catch (Throwable error) {
            Throwable cause = error.getCause() != null ? error.getCause() : error;
            System.err.println("agentpier-overview: failed: " + cause);
        }
        System.err.flush();
        // The runtime's own shutdown would take most of a second.
        Runtime.getRuntime().halt(code);
    }

    private static long number(String text, long max) {
        long value = Long.parseLong(text);
        if (value < 0 || value > max) throw new NumberFormatException(text);
        return value;
    }

    private int run(String[] args) throws Exception {
        final long quietMs;
        final long maxWaitMs;
        try {
            if (args.length != 3 || Integer.parseInt(args[0]) != PROTOCOL) {
                throw new NumberFormatException();
            }
            quietMs = number(args[1], MAX_QUIET_MS);
            maxWaitMs = number(args[2], MAX_WAIT_MS);
        } catch (NumberFormatException error) {
            System.err.println("agentpier-overview: usage: " + PROTOCOL + " <quietMs> <maxWaitMs>");
            return 2;
        }
        Thread watchdog = new Thread(() -> {
            SystemClock.sleep(maxWaitMs + GRACE_MS);
            Runtime.getRuntime().halt(3);
        });
        watchdog.setDaemon(true);
        watchdog.start();

        // As UiAutomationShellWrapper#connect: the accessibility client expects a
        // prepared main looper, and the automation gets a thread of its own.
        Looper.prepareMainLooper();
        HandlerThread thread = new HandlerThread("agentpier-overview");
        thread.start();
        Object connection = Class.forName("android.app.UiAutomationConnection")
                .getDeclaredConstructor().newInstance();
        UiAutomation automation = UiAutomation.class
                .getDeclaredConstructor(
                        Looper.class, Class.forName("android.app.IUiAutomationConnection"))
                .newInstance(thread.getLooper(), connection);
        UiAutomation.class.getMethod("connect", int.class).invoke(automation, CONNECT_FLAGS);
        int code;
        try {
            code = dump(automation, quietMs, maxWaitMs);
        } finally {
            UiAutomation.class.getMethod("disconnect").invoke(automation);
        }
        return code;
    }

    private int dump(UiAutomation automation, long quietMs, long maxWaitMs) throws Exception {
        // Every view, as `uiautomator dump` without `--compressed`.
        AccessibilityServiceInfo info = automation.getServiceInfo();
        info.flags |= AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
        automation.setServiceInfo(info);

        long from = SystemClock.uptimeMillis();
        boolean settled = true;
        if (quietMs > 0 && maxWaitMs > 0) {
            try {
                automation.waitForIdle(quietMs, maxWaitMs);
            } catch (TimeoutException error) {
                settled = false;
            }
        }
        long waitedMs = SystemClock.uptimeMillis() - from;

        // Right after the connection the window in front may not be known yet.
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        for (long end = SystemClock.uptimeMillis() + WINDOW_MS;
                root == null && SystemClock.uptimeMillis() < end; ) {
            SystemClock.sleep(20);
            root = automation.getRootInActiveWindow();
        }
        if (root == null) {
            System.err.println("agentpier-overview: no-window");
            return 1;
        }

        Class<?> displays = Class.forName("android.hardware.display.DisplayManagerGlobal");
        Display display = (Display) displays.getMethod("getRealDisplay", int.class)
                .invoke(displays.getMethod("getInstance").invoke(null), Display.DEFAULT_DISPLAY);
        Point size = new Point();
        display.getRealSize(size);
        screen.set(0, 0, size.x, size.y);

        out.append("{\"settled\":").append(settled)
                .append(",\"waitedMs\":").append(waitedMs).append(",\"nodes\":[");
        walk(root, 0);
        out.append("],\"truncated\":").append(truncated).append('}');

        byte[] body = out.toString().getBytes(StandardCharsets.UTF_8);
        OutputStream stream = System.out;
        stream.write(("agentpier-overview " + PROTOCOL + " " + body.length + "\n")
                .getBytes(StandardCharsets.US_ASCII));
        stream.write(body);
        stream.flush();
        return 0;
    }

    private void walk(AccessibilityNodeInfo node, int depth) {
        if (nodes >= MAX_NODES || out.length() >= MAX_CHARS) {
            truncated = true;
            return;
        }
        if (nodes++ > 0) out.append(',');
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        if (!bounds.intersect(screen)) bounds.setEmpty();
        out.append("{\"bounds\":[").append(bounds.left).append(',').append(bounds.top)
                .append(',').append(bounds.right).append(',').append(bounds.bottom).append(']');
        text("text", node.getText());
        text("resource-id", node.getViewIdResourceName());
        text("class", node.getClassName());
        text("package", node.getPackageName());
        text("content-desc", node.getContentDescription());
        text("hint", node.getHintText());
        flag("checkable", node.isCheckable());
        flag("checked", node.isChecked());
        flag("clickable", node.isClickable());
        if (!node.isEnabled()) out.append(",\"enabled\":false");
        flag("focused", node.isFocused());
        flag("scrollable", node.isScrollable());
        flag("long-clickable", node.isLongClickable());
        flag("password", node.isPassword());
        flag("selected", node.isSelected());
        out.append('}');
        int count = node.getChildCount();
        if (count > 0 && depth >= MAX_DEPTH) {
            truncated = true;
            return;
        }
        for (int index = 0; index < count && !truncated; index++) {
            AccessibilityNodeInfo child = node.getChild(index);
            if (child != null && child.isVisibleToUser()) walk(child, depth + 1);
        }
    }

    private void flag(String name, boolean value) {
        if (value) out.append(",\"").append(name).append("\":true");
    }

    // A text as a JSON string. What XML cannot carry is a dot, as in a uiautomator dump
    // (AccessibilityNodeInfoDumper#stripInvalidXMLChars), and so is half a surrogate pair.
    private void text(String name, CharSequence value) {
        if (value == null || value.length() == 0) return;
        out.append(",\"").append(name).append("\":\"");
        int length = Math.min(value.length(), MAX_TEXT);
        for (int index = 0; index < length; index++) {
            char ch = value.charAt(index);
            if (Character.isHighSurrogate(ch) && index + 1 < length
                    && Character.isLowSurrogate(value.charAt(index + 1))) {
                out.append(ch).append(value.charAt(++index));
            } else if (ch == '"' || ch == '\\') {
                out.append('\\').append(ch);
            } else if (ch == '\n') {
                out.append("\\n");
            } else if (ch == '\t') {
                out.append("\\t");
            } else if (ch == '\r') {
                out.append("\\r");
            } else if (ch < 0x20 || (ch >= 0x7f && ch <= 0x84) || (ch >= 0x86 && ch <= 0x9f)
                    || (ch >= 0xfdd0 && ch <= 0xfddf) || Character.isSurrogate(ch)) {
                out.append('.');
            } else if (ch == 0x85 || ch == 0x2028 || ch == 0x2029) {
                out.append(String.format("\\u%04x", (int) ch));
            } else {
                out.append(ch);
            }
        }
        out.append('"');
    }
}
