function verifyAdmin(req, res, next) {

    if (req.user?.role !== "admin") {
        return res.status(403).json({
            message: "沒有管理員權限"
        });
    }

    next();
}

module.exports = verifyAdmin;