package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestIsLoopbackAddr(t *testing.T) {
	cases := map[string]bool{
		"127.0.0.1:52344": true,
		"127.0.0.1":       true,
		"[::1]:52344":     true,
		"::1":             true,
		"192.168.1.21:80": false,
		"10.0.0.7:9999":   false,
		"":                false,
		"garbage":         false,
	}
	for in, want := range cases {
		if got := isLoopbackAddr(in); got != want {
			t.Errorf("isLoopbackAddr(%q) = %v, 期望 %v", in, got, want)
		}
	}
}

// TestAuthMiddleware 逐条验证「本机免验 + 局域网凭令牌」的规则，
// 因为从本机访问自己的局域网 IP 也会被系统当成回环，无法用真机 HTTP 请求覆盖这条分支。
func TestAuthMiddleware(t *testing.T) {
	const token = "s3cret-token"
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	h := authMiddleware(inner, token)

	do := func(remote, target string, hdr map[string]string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		req.RemoteAddr = remote
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		for _, c := range cookies {
			req.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	if rec := do("127.0.0.1:1111", "/", nil, nil); rec.Code != http.StatusOK {
		t.Errorf("本机访问应放行, 得到 %d", rec.Code)
	}
	if rec := do("192.168.1.21:2222", "/", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("局域网未带令牌应 401, 得到 %d", rec.Code)
	}
	if rec := do("192.168.1.21:2222", "/?token=nope", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("错误令牌应 401, 得到 %d", rec.Code)
	}

	rec := do("192.168.1.21:2222", "/index.html?token="+token, nil, nil)
	if rec.Code != http.StatusFound {
		t.Fatalf("正确令牌应 302, 得到 %d", rec.Code)
	}
	if loc := rec.Header().Get("Location"); loc != "/index.html" {
		t.Errorf("重定向地址应已抹掉令牌, 得到 %q", loc)
	}
	var cookie *http.Cookie
	for _, c := range rec.Result().Cookies() {
		if c.Name == "dcview_token" {
			cookie = c
		}
	}
	if cookie == nil || cookie.Value != token {
		t.Fatalf("未下发 dcview_token Cookie: %v", rec.Result().Cookies())
	}
	if !cookie.HttpOnly {
		t.Error("Cookie 应带 HttpOnly")
	}

	if rec := do("192.168.1.21:2222", "/", nil, []*http.Cookie{cookie}); rec.Code != http.StatusOK {
		t.Errorf("凭 Cookie 应放行, 得到 %d", rec.Code)
	}
	if rec := do("192.168.1.21:2222", "/", map[string]string{"X-DCView-Token": token}, nil); rec.Code != http.StatusOK {
		t.Errorf("凭 X-DCView-Token 请求头应放行, 得到 %d", rec.Code)
	}
	if rec := do("192.168.1.21:2222", "/", map[string]string{"X-DCView-Token": "bad"}, nil); rec.Code != http.StatusUnauthorized {
		t.Errorf("错误请求头应 401, 得到 %d", rec.Code)
	}

	// 未设置令牌时完全不校验
	open := authMiddleware(inner, "")
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "192.168.1.21:2222"
	rec2 := httptest.NewRecorder()
	open.ServeHTTP(rec2, req)
	if rec2.Code != http.StatusOK {
		t.Errorf("未设令牌应放行, 得到 %d", rec2.Code)
	}
}
